/**
 * 现场观察 · 定位归属
 *
 * 定位回执可能迟到，而点位可能在等待期间被改成别的名称。坐标只属于「发起请求
 * 时的点位」，不能因为后来改名就跟着改姓；换过实际点位后，前一个点位的坐标不
 * 能写进新观察；同一点位尚待办理的采样要留在本机日志，便于续办时核对。
 *
 * Reading（一次设备读数）：
 *   lat, lon, accuracy       设备返回的坐标与精度
 *   sampledAt                设备采样时间
 *   requestedAt              发起请求的时间（采样时间缺失时作为排序依据）
 *   receivedAt               回执到达本机的时间
 *   readingId                与请求令牌一致，用来幂等去重
 *   site                     发起请求时的点位（归属来源）
 *   source                   device | resume | restored | failed
 *
 * Sample = Reading + { observationId, adopted, status, note }
 *   observationId 为空 = 尚未进入任何观察，可在本机日志办理。
 *
 * Observation（草稿 / 本机日志记录）：
 *   id, site, note, point, reading, attribution, binding, samples
 */

export const READINGS = {
  adopted: "已采用",
  superseded: "未采用：已有更新的读数",
  older: "未采用：晚于已采用读数",
  tied: "未采用：保留原读数",
  released: "尚未进入观察",
  ended: "尚未进入观察：原观察已结束",
  failed: "定位失败",
};

const identity = (value) => (value == null ? "" : String(value).trim());
const textOf = (value) => (typeof value === "string" ? value : "");

export function hasCoords(sample) {
  return (
    sample != null &&
    Number.isFinite(Number(sample.lat)) &&
    Number.isFinite(Number(sample.lon)) &&
    sample.lat !== "" &&
    sample.lon !== ""
  );
}

/** 点位名称（去首尾空白，避免「东垄 」与「东垄」被当成两个点） */
export function siteOf(record) {
  return textOf(record?.site).trim();
}

function isoOr(value, fallback) {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return value;
  if (typeof value === "number" && Number.isFinite(new Date(value).getTime())) {
    return new Date(value).toISOString();
  }
  return fallback;
}

/**
 * 排序键：先看采样时间，再看发起请求时间，最后看到达时间。
 * 设备采样时间缺失时退回发起时间，避免把「先发起的请求」判成更新。
 */
function rankOf(reading) {
  if (!reading) return [-Infinity, -Infinity, -Infinity];
  const sampled = Date.parse(reading.sampledAt || "");
  const requested = Date.parse(reading.requestedAt || "");
  const received = Date.parse(reading.receivedAt || "");
  const primary = Number.isFinite(sampled) ? sampled : requested;
  return [
    Number.isFinite(primary) ? primary : -Infinity,
    Number.isFinite(requested) ? requested : -Infinity,
    Number.isFinite(received) ? received : -Infinity,
  ];
}

function isOlder(candidate, current) {
  const a = rankOf(candidate);
  const b = rankOf(current);
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

function isNewer(candidate, current) {
  if (isOlder(candidate, current)) return false;
  const a = rankOf(candidate);
  const b = rankOf(current);
  return a.some((value, index) => value !== b[index]);
}

/** 新观察草稿 */
export function emptyObservation(id) {
  return {
    id: identity(id) || crypto.randomUUID(),
    site: "",
    note: "",
    point: null,
    reading: null,
    attribution: null,
    binding: null,
    samples: [],
  };
}

/**
 * 恢复上次未保存的草稿。旧版本只存了 point，没有归属字段，
 * 按当时点位补一份可核对的归属（标记为「本机草稿恢复」）。
 */
export function restoreDraft(raw) {
  const draft = { ...emptyObservation(), ...(raw || {}) };
  draft.id = identity(draft.id) || crypto.randomUUID();
  draft.site = textOf(draft.site);
  draft.note = textOf(draft.note);
  draft.samples = Array.isArray(draft.samples)
    ? draft.samples.map((sample) => ({
        ...sample,
        site: identity(sample.site),
        observationId: identity(sample.observationId),
        readingId: identity(sample.readingId),
        adopted: sample.adopted === true,
        status: textOf(sample.status),
      }))
    : [];

  if (draft.point) {
    draft.point = restoreReading(draft.point, draft.site);
    if (!draft.attribution) {
      draft.attribution = attributionFor(draft, draft.point, "restored", "本机草稿恢复");
    }
    if (!draft.binding) draft.binding = { site: draft.point.site, observed: true, note: "本机草稿恢复" };
    if (!draft.samples.some((sample) => sample.readingId === draft.point.readingId && sample.adopted)) {
      draft.samples.push({
        ...draft.point,
        observationId: draft.id,
        adopted: true,
        status: READINGS.adopted,
        note: "",
      });
    }
  }
  return draft;
}

function restoreReading(reading, site) {
  return {
    ...reading,
    lat: Number(reading.lat),
    lon: Number(reading.lon),
    accuracy: Number(reading.accuracy),
    readingId: identity(reading.readingId) || crypto.randomUUID(),
    site: identity(reading.site) || identity(site),
    sampledAt: textOf(reading.sampledAt),
    requestedAt: textOf(reading.requestedAt) || textOf(reading.sampledAt),
    receivedAt: textOf(reading.receivedAt),
    source: textOf(reading.source) || "restored",
  };
}

function attributionFor(record, point, source, note) {
  return {
    observed: true,
    site: siteOf(record),
    boundSite: identity(point.site) || siteOf(record),
    readingId: identity(point.readingId),
    sampledAt: textOf(point.sampledAt),
    accuracy: Number(point.accuracy),
    source,
    note,
    decidedAt: textOf(point.sampledAt) || textOf(point.receivedAt),
  };
}

/**
 * 发起定位。令牌记下「点位 + 观察编号」；回执只按这个快照归属，
 * 不读回执到达时的当前点位。
 */
export function beginRequest(record, now = new Date()) {
  return {
    token: crypto.randomUUID(),
    observationId: identity(record?.id),
    bindingSite: siteOf(record),
    requestedAt: now.toISOString(),
  };
}

function makeReading(request, coords, now) {
  const receivedAt = now.toISOString();
  return {
    lat: Number(coords?.latitude),
    lon: Number(coords?.longitude),
    accuracy: Number(coords?.accuracy),
    sampledAt: isoOr(coords?.timestamp, request.requestedAt),
    requestedAt: request.requestedAt,
    receivedAt,
    readingId: identity(request.token),
    site: identity(request.bindingSite),
    source: "device",
  };
}

function sampleOf(reading, fields) {
  return {
    ...reading,
    observationId: identity(fields.observationId),
    adopted: fields.adopted === true,
    status: fields.status || READINGS.released,
    note: textOf(fields.note),
  };
}

function withSample(record, sample) {
  const id = identity(sample.readingId);
  const existing = (record.samples || []).some((item) => identity(item.readingId) === id);
  const samples = (record.samples || []).map((item) =>
    identity(item.readingId) === id ? { ...item, ...sample } : item,
  );
  if (!existing) samples.push(sample);
  return { ...record, samples, reading: sample };
}

/**
 * 采用一份读数：本观察只保留较新的有效定位，旧回调不会盖掉新读数。
 * 同一定位重复回执按 readingId 幂等。
 */
function adopt(record, sample, now, source) {
  const current = record.point;
  if (current && !isNewer(sample, current)) {
    return record;
  }
  const reading = { ...sample, source: source || sample.source || "device" };
  const samples = (record.samples || []).map((item) => {
    if (identity(item.readingId) !== identity(reading.readingId)) {
      return item.adopted ? { ...item, adopted: false, status: READINGS.superseded } : item;
    }
    return { ...item, ...reading, adopted: true, status: READINGS.adopted, note: "" };
  });
  if (!samples.some((item) => identity(item.readingId) === identity(reading.readingId))) {
    samples.push({ ...reading, observationId: identity(record.id), adopted: true, status: READINGS.adopted, note: "" });
  }
  return {
    ...record,
    point: { ...reading },
    samples,
    attribution: attributionFor(record, reading, source || "device", "实际设备定位"),
    binding: { site: identity(reading.site), observed: true, note: "设备定位" },
  };
}

/**
 * 收到一次定位成功回执。
 * 返回 { record, outcome, release }：
 *   release 为不属于当前观察、应留在本机待办里的采样（没有则为 null）。
 */
export function receiveReading(record, request, coords, now = new Date()) {
  const reading = makeReading(request, coords, now);
  const sameObservation = identity(record.id) === identity(request.observationId);
  const sameSite = siteOf(record) === identity(request.bindingSite);

  if (!sameObservation || !sameSite) {
    const status = sameSite ? READINGS.ended : READINGS.released;
    const note = sameSite
      ? "发起定位的观察已结束，读数保留待续办"
      : "发起定位时的点位与当前不同，未写入当前观察";
    const released = sampleOf(reading, { observationId: "", adopted: false, status, note });
    return {
      record,
      release: released,
      outcome: { accepted: false, reason: sameSite ? "ended-observation" : "changed-site", site: reading.site, sample: released },
    };
  }

  const duplicate = (record.samples || []).find((item) => identity(item.readingId) === reading.readingId);
  if (duplicate) {
    return {
      record,
      release: null,
      outcome: { accepted: duplicate.adopted, reason: "duplicate", site: reading.site, sample: duplicate },
    };
  }

  if (record.point && !isNewer(reading, record.point)) {
    const reason = isOlder(reading, record.point) ? "older" : "tied";
    const sample = sampleOf(reading, {
      observationId: record.id,
      adopted: false,
      status: reason === "older" ? READINGS.older : READINGS.tied,
    });
    return { record: withSample(record, sample), release: null, outcome: { accepted: false, reason, site: reading.site, sample } };
  }

  const sample = sampleOf(reading, { observationId: record.id, adopted: true, status: READINGS.adopted });
  const next = adopt(withSample(record, sample), sample, now);
  return {
    record: next,
    release: null,
    outcome: { accepted: true, reason: record.point ? "newer" : "first", site: reading.site, sample },
  };
}

/**
 * 定位失败：不写坐标，观察仍可保存；失败依据留在采样流水。
 */
export function receiveFailure(record, request, error, now = new Date()) {
  const site = identity(request.bindingSite);
  const sameObservation = identity(record.id) === identity(request.observationId);
  const sameSite = siteOf(record) === site;
  const note = textOf(error?.message) || "定位失败，可稍后补定位";
  const sample = {
    lat: null,
    lon: null,
    accuracy: null,
    sampledAt: request.requestedAt,
    requestedAt: request.requestedAt,
    receivedAt: now.toISOString(),
    readingId: identity(request.token),
    site,
    source: "failed",
    observationId: sameObservation && sameSite ? identity(record.id) : "",
    adopted: false,
    status: READINGS.failed,
    note,
  };
  return {
    record: withSample(record, sample),
    outcome: { accepted: false, reason: "failed", site, sample, note },
  };
}

/**
 * 更换实际点位：前一个点位已认领的采样退回待办，坐标清空。
 * 返回 { record, release: Sample[] }。
 */
export function changeSite(record, previousSite) {
  const before = identity(previousSite);
  const after = siteOf(record);
  if (before === after) return { record, release: [] };
  const release = [];
  const samples = (record.samples || []).map((sample) => {
    if (identity(sample.site) !== before || identity(sample.observationId) !== identity(record.id)) {
      return sample;
    }
    const released = {
      ...sample,
      observationId: "",
      adopted: false,
      status: READINGS.released,
      note: "换点前采样，尚未进入观察",
    };
    release.push(released);
    return released;
  });
  return {
    record: {
      ...record,
      point: null,
      reading: null,
      attribution: null,
      binding: null,
      samples,
    },
    release,
  };
}

/**
 * 从待办采样办理补定位。同点位且尚未被别的观察认领时才可采用；
 * 显式续办同样较新的读数优先，旧读数不会盖掉新的有效定位。
 */
export function claimPending(record, sample, now = new Date()) {
  if (!hasCoords(sample)) {
    return { record, outcome: { accepted: false, reason: "invalid", sample } };
  }
  if (identity(sample.site) !== siteOf(record)) {
    return { record, outcome: { accepted: false, reason: "changed-site", sample } };
  }
  if (identity(sample.observationId) && identity(sample.observationId) !== identity(record.id)) {
    return { record, outcome: { accepted: false, reason: "claimed", sample } };
  }
  if (record.point && !isNewer(sample, record.point)) {
    return {
      record,
      outcome: {
        accepted: false,
        reason: isOlder(sample, record.point) ? "older" : "tied",
        sample,
        current: record.point,
      },
    };
  }
  const reading = {
    ...sample,
    lat: Number(sample.lat),
    lon: Number(sample.lon),
    accuracy: Number(sample.accuracy),
    readingId: identity(sample.readingId) || crypto.randomUUID(),
    requestedAt: textOf(sample.requestedAt) || textOf(sample.sampledAt),
    sampledAt: textOf(sample.sampledAt),
    observationId: identity(record.id),
    adopted: false,
    status: READINGS.adopted,
    source: textOf(sample.source) || "resume",
  };
  return {
    record: adopt(withSample(record, reading), reading, now, "resume"),
    outcome: { accepted: true, reason: "resume", sample: reading },
  };
}

/** 同点位、尚未进入观察、可办理的采样；不传点位则列出全部 */
export function pendingSamples(samples, site) {
  const wanted = identity(site);
  return (samples || []).filter(
    (sample) =>
      identity(sample.observationId) === "" &&
      hasCoords(sample) &&
      (!wanted || identity(sample.site) === wanted),
  );
}

/** 本观察名下已认领的采样 */
export function samplesOf(record) {
  return (record?.samples || []).filter(
    (sample) => identity(sample.observationId) === identity(record?.id),
  );
}

/** 观察实际绑定的点位（换点后仍能说清是哪一垄） */
export function boundSite(record) {
  return identity(record?.binding?.site || record?.attribution?.boundSite);
}

/**
 * 把一条已保存的观察重新载入草稿，继续为它补定位：保留观察编号与原采样，
 * 保存时更新同一条记录，不会另起新观察。
 */
export function reopenObservation(row) {
  const draft = restoreDraft({ ...row, created: textOf(row?.created) });
  draft.id = identity(row.id) || draft.id;
  draft.site = textOf(row.site);
  draft.note = textOf(row.note);
  draft.point = row.point ? restoreReading(row.point, draft.site) : null;
  draft.attribution = row.attribution || null;
  draft.binding = row.binding || null;
  draft.reading = row.reading || (draft.point ? { ...draft.point } : null);
  draft.samples = Array.isArray(row.samples)
    ? row.samples.map((sample) => ({
        ...sample,
        observationId: identity(sample.observationId) || draft.id,
        adopted: sample.adopted === true,
        status: textOf(sample.status),
      }))
    : [];
  return draft;
}

function unlocatedAttribution(record, now) {
  const site = siteOf(record);
  const reading = record.reading;
  let note = "尚未定位，保存后可继续补定位";
  let source = "none";
  if (reading?.source === "failed") {
    note = `尚未定位：${textOf(reading.note) || "定位失败，可稍后补定位"}`;
    source = "failure";
  } else if (reading && hasCoords(reading) && identity(reading.site) !== site) {
    note = `尚未定位：来自「${identity(reading.site)}」的迟到读数未写入本观察`;
    source = "late";
  }
  return {
    observed: false,
    site,
    boundSite: "",
    readingId: null,
    sampledAt: "",
    accuracy: null,
    source,
    note,
    decidedAt: now.toISOString(),
  };
}

/**
 * 保存观察时固化的记录：定位归属确认 + 实际设备定位或尚未定位的依据。
 * 只收下本观察名下、属于当前点位的采样；别的点位的坐标一律不写进来。
 */
export function saveSnapshot(record, now = new Date()) {
  const site = siteOf(record);
  const point = record.point && identity(record.point.site) === site ? record.point : null;
  const attribution = point
    ? attributionFor(record, point, textOf(point.source) || "device", "实际设备定位")
    : unlocatedAttribution(record, now);
  const samples = samplesOf(record).filter((sample) => identity(sample.site) === site);
  return {
    id: identity(record.id),
    site,
    note: textOf(record.note),
    point: point ? { ...point } : null,
    reading: record.reading ? { ...record.reading } : null,
    attribution,
    binding: point ? { site, observed: true, note: "设备定位" } : null,
    samples: samples.map((sample) => ({ ...sample })),
    created: textOf(record.created) || now.toISOString(),
  };
}

/** 本机日志的归属核对文字 */
export function describeLocality(record) {
  if (record?.point && boundSite(record)) {
    return `归属确认：实际绑定「${boundSite(record)}」· 已采用 ±${Math.round(Number(record.point.accuracy))} 米`;
  }
  if (record?.attribution && record.attribution.observed === false) {
    return `归属确认：${textOf(record.attribution.note) || "尚未定位"}`;
  }
  if (record?.attribution && record.attribution.observed === true) {
    return `归属确认：实际绑定「${boundSite(record)}」`;
  }
  return "归属确认：尚未定位";
}

/** 采样流水里读数的展示文字（含是否已采用，便于核对） */
export function describeSample(sample) {
  const site = identity(sample.site);
  if (sample?.source === "failed" || !hasCoords(sample)) {
    return `${site} · 定位失败：${textOf(sample?.note) || "可稍后补定位"}`;
  }
  const status = textOf(sample.status);
  return [
    site,
    `${Number(sample.lon).toFixed(5)}, ${Number(sample.lat).toFixed(5)}`,
    `±${Math.round(Number(sample.accuracy))} 米`,
    `采样 ${sample.sampledAt || sample.requestedAt || "时间未知"}`,
    status || READINGS.released,
  ].join(" · ");
}

export { identity, textOf };
