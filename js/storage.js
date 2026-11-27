"use strict";

// ============================================================
// Хранилище: localStorage + синхронизация через GitHub Contents API
// Токен хранится только в localStorage браузера (никогда не попадает
// в код и в git). Для приватности данных используется приватный репозиторий.
// ============================================================

const LS_DATA = "paycalendar_data";
const LS_SYNC = "paycalendar_sync";

// --- Локальное хранилище -------------------------------------

function loadLocal() {
  try {
    const raw = localStorage.getItem(LS_DATA);
    return raw ? normalizeData(JSON.parse(raw)) : null;
  } catch (e) {
    console.error("Не удалось прочитать локальные данные:", e);
    return null;
  }
}

function saveLocal(data) {
  try {
    localStorage.setItem(LS_DATA, JSON.stringify(data));
    return true;
  } catch (e) {
    console.error("Не удалось сохранить локальные данные:", e);
    return false;
  }
}

// --- Настройки синхронизации ---------------------------------

function loadSyncConfig() {
  try {
    return JSON.parse(localStorage.getItem(LS_SYNC) || "null") || {
      owner: "", repo: "", path: "payments.json", branch: "", token: "", auto: false
    };
  } catch (e) {
    return { owner: "", repo: "", path: "payments.json", branch: "", token: "", auto: false };
  }
}

function saveSyncConfig(cfg) {
  localStorage.setItem(LS_SYNC, JSON.stringify(cfg));
}

function syncConfigReady(cfg) {
  return Boolean(cfg.owner && cfg.repo && cfg.path && cfg.token);
}

// --- GitHub Contents API -------------------------------------

let _lastSha = null; // sha файла после последней загрузки/записи

function ghUrl(cfg) {
  const p = cfg.path.split("/").map(encodeURIComponent).join("/");
  let url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${p}`;
  if (cfg.branch) url += `?ref=${encodeURIComponent(cfg.branch)}`;
  return url;
}

async function ghLoad(cfg) {
  const res = await fetch(ghUrl(cfg), {
    headers: { "Authorization": `Bearer ${cfg.token}`, "Accept": "application/vnd.github+json" }
  });
  if (res.status === 404) { _lastSha = null; return null; } // файла ещё нет
  if (res.status === 401) throw new Error("401: токен неверный или устарел");
  if (res.status === 403) throw new Error("403: нет доступа к репозиторию (проверьте права токена: Contents Read+Write)");
  if (!res.ok) throw new Error(`GitHub API: HTTP ${res.status}`);
  const meta = await res.json();
  _lastSha = meta.sha;
  const bytes = base64ToBytes(meta.content);
  return new TextDecoder("utf-8").decode(bytes);
}

async function ghSave(cfg, text, message) {
  // Свежий sha нужен, чтобы не затирать чужие правки (422 без него)
  if (_lastSha === null) {
    await ghLoad(cfg); // вернёт null для нового файла, но подставит sha если он есть
  }
  const body = {
    message: message || `Обновление ${cfg.path} (${new Date().toLocaleString("ru-RU")})`,
    content: bytesToBase64(new TextEncoder().encode(text))
  };
  if (_lastSha) body.sha = _lastSha;
  if (cfg.branch) body.branch = cfg.branch;

  const res = await fetch(ghUrl(cfg), {
    method: "PUT",
    headers: { "Authorization": `Bearer ${cfg.token}`, "Accept": "application/vnd.github+json" },
    body: JSON.stringify(body)
  });
  if (res.status === 409 || res.status === 422) {
    _lastSha = null; // файл менялся извне — перезагрузим sha при следующем сохранении
    throw new Error("Файл изменён извне: перезагрузите данные перед сохранением (HTTP " + res.status + ")");
  }
  if (!res.ok) throw new Error(`Сохранение не удалось: HTTP ${res.status}`);
  const meta = await res.json();
  _lastSha = meta.content && meta.content.sha ? meta.content.sha : _lastSha;
}

// --- base64 утилиты (UTF-8 safe) -----------------------------

function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}
