import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import path from "node:path";
import process from "node:process";

const root = path.resolve(import.meta.dirname, "..");
const distIndex = process.argv.indexOf("--dist");
const siteRoot = distIndex >= 0 ? path.resolve(root, process.argv[distIndex + 1] || "dist") : path.join(root, "site");
const requiredFiles = [
  "index.html",
  "404.html",
  "workers/index.html",
  "workerops/index.html",
  "ecosystem/index.html",
  "learn/index.html",
  "download/index.html",
  "about/index.html",
  "status/index.html",
  "css/portal.css",
  "js/portal.js",
  "data/directory.json",
  "data/collections.json",
  "data/portal-status.json",
  "data/download-config.json",
];
const pageFiles = requiredFiles.filter((relative) => relative.endsWith(".html"));
const allowedHosts = new Set([
  "portal.workers.dreamlabs.co.kr",
  "worker-host.dreamlabs.co.kr",
  "workers.dreamlabs.co.kr",
  "worker-meet.dreamlabs.co.kr",
  "manual.workers.dreamlabs.co.kr",
  "assets.dreamlabs.co.kr",
  "hr.dreamlabs.co.kr",
  "github.com",
]);
let checks = 0;

function check(condition, message) {
  checks += 1;
  if (!condition) throw new Error(message);
}

async function read(relative) {
  return readFile(path.join(siteRoot, relative), "utf8");
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(absolute));
    else if (entry.isFile()) files.push(absolute);
    else throw new Error(`Unsupported deploy entry: ${absolute}`);
  }
  return files;
}

function isAllowedPublicUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === "https:" && (allowedHosts.has(parsed.hostname) || parsed.hostname.endsWith(".workers.dreamlabs.co.kr"));
}

for (const relative of requiredFiles) {
  const info = await stat(path.join(siteRoot, relative));
  check(info.isFile() && info.size > 0, `Missing required static file: ${relative}`);
}

for (const relative of pageFiles) {
  const html = await read(relative);
  check(html.includes("Content-Security-Policy"), `${relative}: static CSP is required`);
  check(html.includes('href="/css/portal.css"'), `${relative}: packaged stylesheet is required`);
  check(!/<script(?![^>]*\bsrc=)[^>]*>/iu.test(html), `${relative}: inline scripts are prohibited`);
  check((html.match(/<h1\b/giu) || []).length === 1, `${relative}: exactly one h1 is required`);
  if (relative !== "404.html") check(html.includes('src="/js/portal.js"'), `${relative}: packaged script is required`);

  const anchors = new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map((match) => match[1]));
  for (const match of html.matchAll(/href="#([^"]+)"/gu)) check(anchors.has(match[1]), `${relative}: missing anchor #${match[1]}`);
  for (const match of html.matchAll(/<a\b[^>]*href="(https:\/\/[^"#]+(?:#[^"]*)?)"[^>]*>/giu)) {
    check(isAllowedPublicUrl(match[1]), `${relative}: public URL is not allowlisted: ${match[1]}`);
    check(/\btarget="_blank"/iu.test(match[0]) && /\brel="noreferrer"/iu.test(match[0]), `${relative}: external links must open safely`);
  }
}

const script = await read("js/portal.js");
const directory = JSON.parse(await read("data/directory.json"));
const collections = JSON.parse(await read("data/collections.json"));
const portalStatus = JSON.parse(await read("data/portal-status.json"));
const downloadConfig = JSON.parse(await read("data/download-config.json"));
const importProfile = JSON.parse(await readFile(path.join(root, "contracts/worker-directory-import-phase-a.json"), "utf8"));
const idReservations = JSON.parse(await readFile(path.join(root, "contracts/directory-id-reservations.json"), "utf8"));

check(!/\beval\s*\(/u.test(script), "eval is prohibited");
check(!/\/api\/|Authorization|WebSocket|EventSource|localStorage|sessionStorage/u.test(script), "browser script must not contain runtime/authentication APIs or persisted credentials");
check(script.includes('fetch("/data/portal-status.json"'), "browser must read only the publication boundary snapshot");
check(script.includes('fetch("/build-manifest.json"'), "browser must read the packaged build manifest");
check(script.includes('fetch("/data/download-config.json"'), "browser must read the reviewed public download availability config");
check(!/keyInput|artifactInput|formData|URLSearchParams\([^)]*key/iu.test(script), "browser script must not handle a download key");

check(directory.schemaVersion === "2.0.0", "Unsupported directory schemaVersion");
check(Number.isFinite(Date.parse(directory.reviewedAt)), "directory reviewedAt must be an ISO timestamp");
check(/(?:Z|[+-]\d{2}:\d{2})$/u.test(directory.reviewedAt), "directory reviewedAt must include an explicit RFC 3339 offset");
check(directory.source?.kind === "operator-reviewed-directory", "Directory source kind is invalid");
check(Array.isArray(directory.items) && directory.items.length > 0, "Directory items are required");

const ids = new Set();
const kinds = new Set(["worker", "product", "service", "business-system", "guide", "standard", "explanation"]);
const accessValues = new Set(["public", "login-required", "access-controlled", "restricted"]);
const availabilityValues = new Set(["https-observed", "manifest-backed", "candidate-only", "unavailable"]);
check(importProfile.schemaVersion === "1.0.0" && importProfile.contractId === "dreamlabs.portal-worker-import.phase-a", "Phase-A import profile is invalid");
check(importProfile.source?.path === "site/data/directory.json"
  && importProfile.source?.directorySchemaVersion === "2.0.0"
  && importProfile.source?.sourceKind === "operator-reviewed-directory", "Phase-A import source is invalid");
check(importProfile.selection?.kind === "worker" && importProfile.selection?.exposure === "public-listable", "Phase-A selection is invalid");
check(importProfile.semantics?.itemArrayOrder === "non-semantic-consumer-sorts-by-portal-id"
  && importProfile.semantics?.tagArrayOrder === "preserved-and-change-significant"
  && importProfile.semantics?.digestOwner === "worker-consumer-projection"
  && importProfile.semantics?.authorization === "none"
  && importProfile.semantics?.credentials === "prohibited", "Phase-A semantics are invalid");
check(Buffer.byteLength(await read("data/directory.json"), "utf8") <= importProfile.limits.maxUtf8Bytes,
  "Directory exceeds the Phase-A UTF-8 byte limit");
check(directory.items.length >= importProfile.limits.items.minimum && directory.items.length <= importProfile.limits.items.maximum,
  "Directory item count is outside the Phase-A limit");

check(idReservations.schemaVersion === "1.0.0"
  && idReservations.policy?.idsNeverReassigned === true
  && idReservations.policy?.removedIdsRemainReserved === true
  && idReservations.policy?.semanticIdentityReviewRequired === true
  && Array.isArray(idReservations.entries), "Directory ID reservations are invalid");
const reservationById = new Map();
for (const entry of idReservations.entries) {
  check(typeof entry.id === "string" && !reservationById.has(entry.id), `Invalid or duplicate reserved directory id: ${entry.id}`);
  check(kinds.has(entry.kind) && ["active", "retired"].includes(entry.status), `${entry.id}: invalid directory ID reservation`);
  reservationById.set(entry.id, entry);
}
for (const item of directory.items) {
  check(typeof item.id === "string" && /^[a-z0-9-]+$/u.test(item.id) && !ids.has(item.id), `Invalid or duplicate directory id: ${item.id}`);
  ids.add(item.id);
  check(kinds.has(item.kind), `${item.id}: invalid kind`);
  check(typeof item.title === "string" && item.title.length > 0, `${item.id}: title is required`);
  check(typeof item.summary === "string" && item.summary.length > 0, `${item.id}: summary is required`);
  check(isAllowedPublicUrl(item.url), `${item.id}: URL is not allowlisted`);
  check(Array.isArray(item.audiences) && item.audiences.length > 0, `${item.id}: audiences are required`);
  check(Array.isArray(item.tags) && item.tags.length > 0, `${item.id}: tags are required`);
  check(accessValues.has(item.access), `${item.id}: invalid access`);
  check(item.exposure === "public-listable", `${item.id}: only public-listable entries may be published`);
  check(availabilityValues.has(item.availability), `${item.id}: invalid availability`);
  check(Number.isFinite(Date.parse(item.linkReview?.observedAt)), `${item.id}: link review timestamp is invalid`);
  check(/(?:Z|[+-]\d{2}:\d{2})$/u.test(item.linkReview?.observedAt || ""), `${item.id}: link review timestamp must include an explicit offset`);
  check(Array.isArray(item.actions) && item.actions.length > 0, `${item.id}: at least one action is required`);
  for (const action of item.actions) check(typeof action.label === "string" && isAllowedPublicUrl(action.url), `${item.id}: invalid action`);

  const reservation = reservationById.get(item.id);
  check(reservation?.status === "active" && reservation.kind === item.kind, `${item.id}: active directory ID reservation is required`);
  check(item.id.length <= importProfile.limits.id.maximumLength
    && new RegExp(importProfile.limits.id.pattern, "u").test(item.id), `${item.id}: incompatible Phase-A id`);
  if (item.kind === importProfile.selection.kind && item.exposure === importProfile.selection.exposure) {
    const control = /[\u0000-\u001f\u007f]/u;
    check(item.title === item.title.trim() && item.title.length >= importProfile.limits.title.minimumLength
      && item.title.length <= importProfile.limits.title.maximumLength && !control.test(item.title), `${item.id}: incompatible Phase-A title`);
    check(item.summary === item.summary.trim() && item.summary.length >= importProfile.limits.summary.minimumLength
      && item.summary.length <= importProfile.limits.summary.maximumLength && !control.test(item.summary), `${item.id}: incompatible Phase-A summary`);
    check(item.tags.length >= importProfile.limits.tags.minimumItems && item.tags.length <= importProfile.limits.tags.maximumItems
      && new Set(item.tags).size === item.tags.length, `${item.id}: incompatible Phase-A tags`);
    for (const tag of item.tags) check(typeof tag === "string" && tag === tag.trim()
      && tag.length >= importProfile.limits.tags.itemMinimumLength && tag.length <= importProfile.limits.tags.itemMaximumLength
      && !control.test(tag), `${item.id}: incompatible Phase-A tag`);
    let representative;
    try { representative = new URL(item.url); } catch { representative = null; }
    const authority = item.url.slice("https://".length).split(/[/?#]/u, 1)[0];
    check(Boolean(representative) && item.url.length <= importProfile.limits.representativeUrl.maximumLength
      && representative.protocol === "https:" && !representative.username && !representative.password
      && !/:\d+$/u.test(authority) && isIP(representative.hostname) === 0
      && !importProfile.limits.representativeUrl.forbiddenHosts.includes(representative.hostname)
      && !importProfile.limits.representativeUrl.forbiddenHostSuffixes.some((suffix) => representative.hostname.endsWith(suffix)),
    `${item.id}: incompatible Phase-A representative URL`);
  }
}
for (const reservation of reservationById.values()) {
  const current = directory.items.find((item) => item.id === reservation.id);
  check(reservation.status === "retired" ? !current : Boolean(current), `${reservation.id}: reservation status does not match the directory`);
}
check(directory.items.filter((item) => item.kind === "worker").length === 8, "Exactly eight public-listable Workers are expected");
check(directory.items.some((item) => item.id === "hr-system" && item.kind === "business-system"), "HR must remain a connected business system");

check(collections.schemaVersion === "2.0.0" && Array.isArray(collections.collections), "Collections contract is invalid");
const collectionIds = new Set();
for (const collection of collections.collections) {
  check(typeof collection.id === "string" && !collectionIds.has(collection.id), `Invalid or duplicate collection: ${collection.id}`);
  collectionIds.add(collection.id);
  check(Array.isArray(collection.itemIds) && collection.itemIds.length > 0, `${collection.id}: itemIds are required`);
  for (const itemId of collection.itemIds) check(ids.has(itemId), `${collection.id}: unknown item ${itemId}`);
}

check(portalStatus.schemaVersion === "2.0.0", "Unsupported portal status schemaVersion");
check(portalStatus.mode === "public-static-directory", "Portal mode must remain static");
check(portalStatus.runtimeAuthority === false && portalStatus.liveWorkerData === false, "Portal must not claim runtime authority or live data");
check(Number.isFinite(Date.parse(portalStatus.catalogReviewedAt)), "Portal catalog review timestamp is invalid");
check(portalStatus.catalogReviewedAt === directory.reviewedAt, "Portal status must show the directory review timestamp");

check(downloadConfig.schemaVersion === "3.0.0", "Unsupported download config schemaVersion");
check(typeof downloadConfig.enabled === "boolean", "download enabled must be boolean");
check(downloadConfig.provider === "portal-static", "download provider must be the Portal static artifact");
check(downloadConfig.access === "password-protected", "download access must remain explicitly password-protected");
check(typeof downloadConfig.url === "string", "download URL must be a string");
check(downloadConfig.source?.kind === "github-release-asset", "download source must be a GitHub release asset");
check(typeof downloadConfig.source?.releaseTag === "string" && downloadConfig.source.releaseTag.length > 0, "download release tag is required");
check(isAllowedPublicUrl(downloadConfig.source?.assetUrl), "download release asset URL is not allowlisted");
check(typeof downloadConfig.artifact?.id === "string" && /^[a-z0-9][a-z0-9._-]*$/u.test(downloadConfig.artifact.id), "download artifact id is invalid");
check(typeof downloadConfig.artifact?.label === "string" && downloadConfig.artifact.label.length > 0, "download artifact label is required");
if (downloadConfig.enabled) {
  check(downloadConfig.url === `/downloads/${downloadConfig.artifact.filename}`, "enabled download URL must use the exact Portal downloads path");
  check(downloadConfig.artifact.status === "release-uploaded", "enabled download artifact must be uploaded to the release");
  check(typeof downloadConfig.artifact.version === "string" && downloadConfig.artifact.version.length > 0, "enabled download artifact version is required");
  check(typeof downloadConfig.artifact.filename === "string" && downloadConfig.artifact.filename.endsWith(".zip"), "enabled download artifact filename is required");
  check(Number.isSafeInteger(downloadConfig.artifact.sizeBytes) && downloadConfig.artifact.sizeBytes > 0, "enabled download artifact size is required");
  check(/^[a-f0-9]{64}$/u.test(downloadConfig.artifact.sha256), "enabled download artifact SHA-256 is required");
  check(downloadConfig.artifact.protection === "zipcrypto", "enabled download artifact protection is invalid");
} else {
  check(downloadConfig.url === "", "disabled download URL must remain empty");
  check(downloadConfig.artifact.status === "not-published", "disabled download artifact must not claim publication");
}

const downloadPage = await read("download/index.html");
check(/<a\b[^>]*data-download-link/iu.test(downloadPage), "download page must provide a Portal ZIP link target");
check(!/<form\b|name="key"|type="password"/iu.test(downloadPage), "download page must not contain the retired key form");
check(/form-action 'none'/u.test(downloadPage), "download page CSP must prohibit form submission");

if (distIndex >= 0 && downloadConfig.enabled) {
  const artifactPath = path.join(siteRoot, downloadConfig.url.slice(1));
  const artifactInfo = await stat(artifactPath);
  check(artifactInfo.isFile() && artifactInfo.size === downloadConfig.artifact.sizeBytes, "packaged download artifact size does not match config");
  const artifactHash = createHash("sha256").update(await readFile(artifactPath)).digest("hex");
  check(artifactHash === downloadConfig.artifact.sha256, "packaged download artifact SHA-256 does not match config");
}

const files = await walk(siteRoot);
for (const file of files) {
  if (!/\.(?:html|css|js|json|svg)$/iu.test(file)) continue;
  const content = await readFile(file, "utf8");
  const relative = path.relative(siteRoot, file);
  check(!/gh[opusr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._~+\-/]{12,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u.test(content), `Possible secret in ${relative}`);
  check(!/\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b/u.test(content), `Private network address in ${relative}`);
  check(!/\b(?:worker00|srv\d+|req-[a-f0-9]{16,})\b/iu.test(content), `Internal operational identifier in ${relative}`);
  check(!/[A-Za-z]:\\(?:dreamlabs|Users)\\/iu.test(content), `Local filesystem path in ${relative}`);
  const urlContent = content.replaceAll('xmlns="http://www.w3.org/2000/svg"', "");
  check(!/http:\/\//iu.test(urlContent), `Insecure HTTP URL in ${relative}`);
}

if (distIndex < 0) {
  const assetLock = JSON.parse(await readFile(path.join(root, "config", "asset-lock.json"), "utf8"));
  check(assetLock.schemaVersion === "2.0.0", "Unsupported asset lock schemaVersion");
  check(assetLock.reference?.site === "https://assets.dreamlabs.co.kr/", "Unexpected asset reference site");
  check(assetLock.reference?.manifestVersion === "0.1.3", "Unexpected Asset Pack manifest version");
  check(assetLock.reference?.catalogStatus === "candidate-inspection" && assetLock.reference?.approvalStatus === "mixed", "Asset Pack candidate and approval states must remain explicit");
  check(assetLock.packaging?.mode === "hybrid" && assetLock.packaging?.runtimeHotlink === true, "Approved runtime asset must use the tracked Asset Pack origin");
  check(assetLock.packaging?.allowedOrigin === "https://assets.dreamlabs.co.kr", "Unexpected runtime asset origin");
  check(assetLock.assets?.some((asset) => asset.url === "https://assets.dreamlabs.co.kr/agents/dreamlabs-worker/icon/dreamlabs-bot-icon.png" && asset.sourceApprovalStatus === "approved" && asset.portalRuntimeApplied === true), "Approved Worker Agent icon must be tracked as runtime-applied");
  check((await read("learn/index.html")).includes(`href="${assetLock.reference?.manifest}"`), "Learn must link to the tracked Asset Pack manifest");
  for (const relative of pageFiles) {
    const html = await read(relative);
    check(html.includes("https://assets.dreamlabs.co.kr"), `${relative}: Asset Pack origin must be declared`);
  }
}

console.log(`static validation passed: ${checks} checks, ${directory.items.length} directory items`);
