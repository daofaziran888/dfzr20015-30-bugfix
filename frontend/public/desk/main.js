import { $, list, action, notify } from "./client.js";
import {
  beginRequest,
  changeSite,
  claimPending,
  describeLocality,
  describeSample,
  boundSite,
  emptyObservation,
  pendingSamples,
  receiveFailure,
  receiveReading,
  restoreDraft,
  reopenObservation,
  samplesOf,
  saveSnapshot,
  siteOf,
} from "./attribution.js";

const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("field-notebook-v1", 1);
  request.onupgradeneeded = () =>
    request.result.createObjectStore("observations", { keyPath: "id" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function records() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("observations")
      .objectStore("observations")
      .getAll();
    request.onsuccess = () =>
      resolve(
        request.result.sort((a, b) => b.created.localeCompare(a.created)),
      );
    request.onerror = () => reject(request.error);
  });
}

async function store(row) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction("observations", "readwrite");
    tx.objectStore("observations").put(row);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("本机存储不可用"));
  });
}

const draftKey = "field-notebook-draft";
const samplesKey = "field-notebook-samples";

let draft;
let draftSite = "";
/** 草稿若来自本机日志里的已保存观察，记下它的编号 */
let savedFor = "";
try {
  draft = restoreDraft(JSON.parse(localStorage.getItem(draftKey) || "{}"));
} catch {
  draft = emptyObservation();
  notify("未能恢复上次草稿", true);
}
/** 输入框已经显示的点位；与草稿点位不同即说明用户已换点，待结算 */
draftSite = draft.site;

/** 本机采样池：已保存观察的读数留在日志里核对；尚未进入观察的采样可续办 */
let pool = [];
try {
  const saved = JSON.parse(localStorage.getItem(samplesKey) || "[]");
  if (Array.isArray(saved)) pool = saved;
} catch {
  notify("未能恢复上次采样记录", true);
}

function persistPool() {
  try {
    localStorage.setItem(samplesKey, JSON.stringify(pool));
  } catch {
    notify("采样记录写入失败，请检查本机可用空间", true);
  }
}

function sameId(a, b) {
  return (a || "") === (b || "");
}

/** 把采样收进池子；同一定位重复回执只更新，不重复记 */
function retain(samples) {
  for (const sample of samples || []) {
    if (!sample) continue;
    const index = pool.findIndex((item) => sameId(item.readingId, sample.readingId));
    if (index < 0) pool.push(sample);
    else pool[index] = { ...pool[index], ...sample };
  }
  persistPool();
}

/** 尚未进入任何观察、可办理的采样合进当前草稿，路页面与本机日志都看得到 */
function mergePool() {
  for (const sample of pool) {
    if (sample.observationId) continue;
    const index = draft.samples.findIndex((item) => sameId(item.readingId, sample.readingId));
    if (index < 0) draft.samples.push(sample);
    else draft.samples[index] = { ...draft.samples[index], ...sample };
  }
}

mergePool();

/** 以输入框为准结算点位：改名即换点，旧点位的坐标与采样不跟过来 */
function settleSite(previous = draftSite) {
  draftSite = $("site").value;
  detachIfRenamed();
  if (previous.trim() === siteOf(draft)) {
    draft.site = draftSite;
    return 0;
  }
  const changed = changeSite({ ...draft, site: draftSite }, previous);
  draft = changed.record;
  retain(changed.release);
  mergePool();
  return changed.release.length;
}

function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${Math.round(point.accuracy)} 米）`
    : "尚未定位";
}

function refreshLocation() {
  const site = siteOf(draft);
  const ready = pendingSamples(draft.samples, site);
  $("location").textContent = draft.point
    ? `${coordinates(draft.point)} · 归属「${draft.binding?.site || site}」${
        ready.length ? ` · ${ready.length} 份同点位采样可续办` : ""
      }`
    : `尚未定位${ready.length ? ` · ${ready.length} 份${site}采样可续办` : ""}`;
}

function saveDraft() {
  draft.note = $("note").value;
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}

/** 输入的笔记立即落草稿；点位名称改动在失焦、记录定位或保存前才结算换点 */
$("form").addEventListener("input", (event) => {
  if (event.target && event.target.id === "note") {
    draft.note = $("note").value;
    saveDraft();
  }
});

/**
 * 已保存的观察被重新载入后又换了点位名：另起一条观察，不把旧记录改姓。
 * 没有定位的老观察在重新打开时也占着原编号，改名同样要另起，避免覆盖。
 */
function detachIfRenamed() {
  if (!savedFor || boundSite(draft) === siteOf(draft)) return;
  savedFor = "";
  draft = emptyObservation();
  draft.site = $("site").value;
  draft.note = $("note").value;
  draftSite = draft.site;
  notify("已换点位，原点位观察保留在日志里，将另存为新观察", true);
}

/** 失焦/确认点位时才结算换点：前一个点位的坐标与采样不跟到新观察 */
$("site").addEventListener("change", () => {
  const previous = draftSite;
  const released = settleSite(previous);
  draft.note = $("note").value;
  saveDraft();
  refreshLocation();
  refresh().catch((error) => notify(error.message, true));
  if (released) notify("已换点位，原点位采样留在本机日志");
});

window.addEventListener("pagehide", () => {
  settleSite();
  saveDraft();
});

action($("locate"), "click", async () => {
  settleSite();
  if (!navigator.geolocation)
    throw new Error("此设备无法定位，可以手工填写点位");
  const request = beginRequest(draft);
  try {
    const pos = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        timeout: 10000,
        enableHighAccuracy: true,
      }),
    );
    // 回执归属只看请求令牌里的点位与观察，不看此刻输入框写的是哪一垄
    settleSite(request.bindingSite);
    const result = receiveReading(draft, request, pos.coords);
    draft = result.record;
    retain([result.release, ...samplesOf(draft)]);
    refreshLocation();
    await refresh();
    if (result.outcome.accepted) {
      notify(`定位已加入「${request.bindingSite}」`);
    } else if (result.outcome.reason === "changed-site") {
      notify(
        `「${request.bindingSite}」的迟到读数已留在本机日志，未写入当前观察，可回到该点位续办`,
        true,
      );
    } else if (
      result.outcome.reason === "older" || result.outcome.reason === "tied"
    ) {
      notify(`已保留较新的「${siteOf(draft)}」定位（±${Math.round(draft.point.accuracy)} 米），本次读数未覆盖`);
    } else if (result.outcome.reason === "duplicate") {
      notify("这次定位已经采用过了");
    } else {
      notify("定位已记录");
    }
  } catch (error) {
    const result = receiveFailure(draft, request, error);
    draft = result.record;
    retain(samplesOf(draft));
    refreshLocation();
    await refresh();
    const ready = pendingSamples(pool, siteOf(draft));
    notify(
      ready.length
        ? `${result.outcome.note}；本机日志有同点位待办理采样，可继续补定位`
        : `${result.outcome.note}；仍可保存无定位的观察`,
      true,
    );
  } finally {
    saveDraft();
  }
});

function samplesBlock(record) {
  const box = document.createElement("div");
  for (const sample of samplesOf(record)) {
    const line = document.createElement("small");
    line.textContent = `日志：${describeSample(sample)}`;
    box.append(line);
  }
  return box;
}

function pendingBlock(sample) {
  const article = document.createElement("article");
  const title = document.createElement("strong");
  const text = document.createElement("small");
  const hint = document.createElement("small");
  const resume = document.createElement("button");
  title.textContent = `待续办 · ${sample.site}`;
  text.textContent = describeSample(sample);
  hint.textContent = "尚未进入观察，可核对读数后办理补定位";
  resume.type = "button";
  resume.className = "secondary";
  resume.textContent = "办理补定位";
  resume.addEventListener("click", () => {
    settleSite();
    if (siteOf(draft) !== siteOf(sample)) {
      notify(`这份采样属于「${siteOf(sample)}」，回到该点位再办理`, true);
      return;
    }
    const result = claimPending(draft, sample);
    if (!result.outcome.accepted) {
      notify(
        result.outcome.reason === "older" || result.outcome.reason === "tied"
          ? "当前观察已有较新的定位，未采用这份读数"
          : result.outcome.reason === "changed-site"
            ? "当前点位已不同，不能写入这份采样"
            : result.outcome.reason === "claimed"
              ? "这份采样已归入其他观察"
              : "这份采样暂时不能办理",
        true,
      );
      return;
    }
    draft = result.record;
    retain([draft.point]);
    refreshLocation();
    saveDraft();
    refresh().catch((error) => notify(error.message, true));
    notify(`已为「${siteOf(sample)}」补上定位`);
  });
  article.append(title, text, hint, resume);
  return article;
}

/** 本机日志：已保存观察的实际定位归属依据 + 同点位尚未进入观察的采样 */
async function refresh() {
  const saved = await records();
  const nodes = saved.map((row) => {
    const article = document.createElement("article");
    const title = document.createElement("strong");
    const text = document.createElement("p");
    const meta = document.createElement("small");
    const basis = document.createElement("small");
    title.textContent = row.site;
    text.textContent = row.note;
    meta.textContent = `${new Date(row.created).toLocaleString()} · ${coordinates(row.point)}`;
    basis.textContent = `${describeLocality(row)} · ${
      row.point
        ? `依据：实际设备定位 ${row.point.lat.toFixed(5)}, ${row.point.lon.toFixed(5)}`
        : `依据：${(row.attribution && row.attribution.note) || "尚未定位"}`
    }`;
    article.append(title, text, meta, basis, samplesBlock(row));
    if (!row.point) {
      const resume = document.createElement("button");
      resume.type = "button";
      resume.className = "secondary";
      resume.textContent = "继续为这条观察补定位";
      resume.addEventListener("click", () => {
        draft = reopenObservation(row);
        // 重新载入用原编号续办；再改名时 detachIfRenamed 会另起观察
        savedFor = draft.id;
        draftSite = draft.site;
        $("site").value = draft.site;
        $("note").value = draft.note;
        refreshLocation();
        saveDraft();
        notify(`已载入「${draft.site}」的观察，可记录当前位置补定位`);
      });
      article.append(resume);
    }
    return article;
  });

  const sameSite = pendingSamples(pool, siteOf(draft));
  for (const sample of sameSite) {
    nodes.unshift(pendingBlock(sample));
  }

  list(nodes, (node) => node, "本机尚无观察记录。");
  return sameSite;
}

action($("form"), "submit", async () => {
  settleSite();
  draft.note = $("note").value;
  if (!draft.site.trim() || !draft.note.trim())
    throw new Error("请填写点位和笔记");
  detachIfRenamed();
  const row = saveSnapshot(draft);
  await store(row);
  retain(row.samples);
  savedFor = "";
  draft = emptyObservation();
  mergePool();
  $("form").reset();
  draftSite = draft.site;
  // 刷新日志前先落地，避免恢复出的旧观察盖住刚保存的记录
  saveDraft();
  refreshLocation();
  saveDraft();
  const pending = await refresh();
  notify(
    row.point
      ? `已保存「${row.site}」的观察，定位归属确认已记录`
      : `已保存「${row.site}」的观察，尚未定位，可继续补定位${
          pending.length ? `（本机还有 ${pending.length} 份同点位采样）` : ""
        }`,
  );
});

action($("export"), "click", async () => {
  const payload = {
    observations: await records(),
    pending: pendingSamples(pool, null),
  };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "field-notebook.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

refresh().catch((error) => notify(error.message, true));
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));
