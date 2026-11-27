"use strict";

// ============================================================
// Модель данных платёжного календаря (схема 1)
// ============================================================

// Статусов всего два: «Ожидается» (платёж в плане) и «Оплачено» (платёж
// совершён в этом периоде). «Закрытый» кредит строкой не хранится: при
// погашении (долг 0) строка удаляется, а в старых данных со статусом
// «Закрыт» она удаляется при загрузке.
const STATUSES = ["Ожидается", "Оплачено"];

// Задел на будущее (поля опциональны, сейчас не используются в UI):
//  - статьи: справочник статей расходов (ид, название)
//  - кредиты[].категория: ссылка(ид) на статью расхода
//  - кредиты[].источник: ссылка(ид) на доход, с которого списывается платёж
//  - пользователи/роли: многопользовательский доступ и права на ячейки
const EMPTY_DATA = {
  "схема": 1,
  "настройки": { "валюта": "RUB", "период": "", "начальный_остаток": 0, "уплачено_в_периоде": 0 },
  "статьи": [],
  "пользователи": [],
  "роли": [],
  "доходы": [],
  "кредиты": []
};

// --- Справочник статей расходов ------------------------------

function normalizeСтатьи(raw) {
  return (Array.isArray(raw) ? raw : []).map((s, i) => ({
    "ид": s["ид"] || (i + 1),
    "название": String(s["название"] || "Статья " + (i + 1))
  })).filter(s => s["название"]);
}

// --- Валидация и нормализация --------------------------------

function normalizeData(raw) {
  const d = JSON.parse(JSON.stringify(EMPTY_DATA));
  if (raw && typeof raw === "object") {
    d["настройки"] = Object.assign(d["настройки"], raw["настройки"] || {});
    d["статьи"] = normalizeСтатьи(raw["статьи"]);
    d["пользователи"] = Array.isArray(raw["пользователи"]) ? raw["пользователи"] : [];
    d["роли"] = Array.isArray(raw["роли"]) ? raw["роли"] : [];
    d["доходы"] = Array.isArray(raw["доходы"]) ? raw["доходы"] : [];
    d["кредиты"] = Array.isArray(raw["кредиты"]) ? raw["кредиты"] : [];
  }
  // Пустых строк с банками быть не должно (фильтр до автозаполнения полей)
  d["кредиты"] = d["кредиты"].filter(c => c && !isEmptyCredit(c));
  // Строки «Закрыт» (только старые данные) убираются из списка при загрузке:
  // отдельный статус закрытого кредита больше не используется
  d["кредиты"] = d["кредиты"].filter(c => String(c["статус"] || "") !== "Закрыт");
  d["кредиты"].forEach((c, i) => {
    c["ид"] = c["ид"] || (i + 1);
    c["банк"] = String(c["банк"] || "Без названия");
    c["общий_долг"] = numOrNull(c["общий_долг"]);
    c["сумма_к_оплате"] = numOrNull(c["сумма_к_оплате"]);
    c["статус"] = STATUSES.includes(c["статус"]) ? c["статус"] : "Ожидается";
    c["комментарий"] = String(c["комментарий"] || "");
    c["категория"] = c["категория"] === undefined ? null : (c["категория"] || null);
    c["источник"] = c["источник"] === undefined ? null : (c["источник"] || null);
    c["дата_грейса"] = plausibleDate(isoOrNull(c["дата_грейса"]));
    c["дата_платежа"] = plausibleDate(isoOrNull(c["дата_платежа"]));
    // Чек-бокс «повторяющийся»: одинаковый ежемесячный платёж. При возврате
    // из «Оплачено» в «Ожидается» сумма и дата (+1 месяц) ставятся автоматически.
    c["повторяющийся"] = Boolean(c["повторяющийся"]);
    c["ежемесячный_платёж"] = numOrNull(c["ежемесячный_платёж"]);
    // Книга учёта: сколько вычтено из остатков последней оплатой (для отката)
    c["уплачено_последняя"] = numOrNull(c["уплачено_последняя"]);
  });
  d["доходы"].forEach((x, i) => {
    x["ид"] = x["ид"] || (i + 1);
    x["название"] = String(x["название"] || "Доход");
    x["сумма"] = Number(x["сумма"]) || 0;
    // Дата дохода не привязана жёстко: отсутствует = «поступает до первого платежа периода»
    x["дата"] = plausibleDate(isoOrNull(x["дата"]));
  });
  if (!d["настройки"]["период"]) d["настройки"]["период"] = guessPeriod(d);
  sortCredits(d);
  return d;
}

// Строки банков: по возрастанию даты платежа (ранняя -> поздняя),
// без даты — в конце, при равных датах — по ид.
// Вызывается при нормализации (в т.ч. пакетный ввод) и после правки даты.
function sortCredits(d) {
  d["кредиты"].sort((a, b) => {
    const da = a["дата_платежа"] || "9999-99-99";
    const db = b["дата_платежа"] || "9999-99-99";
    if (da !== db) return da.localeCompare(db);
    return (Number(a["ид"]) || 0) - (Number(b["ид"]) || 0);
  });
}

// Статус -> «Оплачено» (по спецификации Excel-календаря):
//  1) долг (B) уменьшается на сумму платежа;
//  2) сумма к оплате (D) обнуляется («уменьшается на сумму платежа»);
//  3) счётчик «уплачено_в_периоде» (аналог G2) растёт: платёж уже потрачен,
//     все остатки его учитывают;
//  4) если долг стал 0 — кредит полностью погашен: строка удаляется
//     (статус «Закрыт» больше не используется).
function applyPaidStatus(c, data) {
  const оплата = (c["сумма_к_оплате"] || 0);
  let погашенПолностью = false;
  if (оплата > 0) {
    // Повторяющийся платёж: запоминаем сумму ежемесячного платежа заранее
    if (c["повторяющийся"]) c["ежемесячный_платёж"] = оплата;
    c["общий_долг"] = Math.max(0, (c["общий_долг"] || 0) - оплата);
    data["настройки"]["уплачено_в_периоде"] =
      (Number(data["настройки"]["уплачено_в_периоде"]) || 0) + оплата;
    c["сумма_к_оплате"] = null;
    // Помним, сколько в последний раз вычтено из остатков (для отката)
    c["уплачено_последняя"] = оплата;
    погашенПолностью = (c["общий_долг"] || 0) === 0;
  }
  c["статус"] = "Оплачено";
  return { оплата, погашенПолностью };
}

// Оплачено -> Ожидается: строка возвращается в план.
// Повторяющийся платёж: сумма и дата (+1 месяц после оплаченной) автоматически.
function revertPaidStatus(c) {
  c["статус"] = "Ожидается";
  if (c["повторяющийся"] && (c["ежемесячный_платёж"] || 0) > 0) {
    c["сумма_к_оплате"] = c["ежемесячный_платёж"];
    c["дата_платежа"] = addMonthIso(c["дата_платежа"]);
    return true;
  }
  return false;
}

// «Отмена» при откате «Оплачено» → «Ожидается»: платежа НЕ было.
// Возврат вычета в полном объёме: «уплачено_в_периоде» уменьшается
// (деньги возвращаются в свободный остаток), общий долг остаётся
// таким же, каким был до оплаты. Возвращает сумму возврата (или 0).
function откатитьОплату(c, data) {
  const вычтено = Number(c["уплачено_последняя"]) || 0;
  if (вычтено <= 0) return 0;
  data["настройки"]["уплачено_в_периоде"] =
    Math.max(0, (Number(data["настройки"]["уплачено_в_периоде"]) || 0) - вычтено);
  c["общий_долг"] = (Number(c["общий_долг"]) || 0) + вычтено;
  c["уплачено_последняя"] = null;
  return вычтено;
}

// --- Маска даты ДД.ММ.ГГГГ -----------------------------------
// digits -> "21052026" -> "21.05.2026"
function maskDateText(digits) {
  const d = String(digits).replace(/\D/g, "").slice(0, 8);
  let out = d.slice(0, 2);
  if (d.length >= 3) out += "." + d.slice(2, 4);
  if (d.length >= 5) out += "." + d.slice(4, 8);
  return out;
}

// "21.05.2026" -> { state: "ok", iso } | { state: "partial" } | { state: "invalid" }
function parseMaskedDate(text) {
  const digits = String(text || "").replace(/\D/g, "");
  if (!digits.length) return { state: "empty" };
  if (digits.length < 8) return { state: "partial" };
  const iso = plausibleDate(isoOrNull(maskDateText(digits)));
  return iso ? { state: "ok", iso } : { state: "invalid" };
}

function nextMonth(месяц) {
  const m = месяцыПроверка(месяц);
  if (!m) return "";
  const y = Number(m[1]), mo = Number(m[2]);
  return mo === 12 ? (y + 1) + "-01" : y + "-" + String(mo + 1).padStart(2, "0");
}

// "2026-10" -> match-массив или null
function месяцыПроверка(месяц) {
  return String(месяц || "").match(/^(\d{4})-(\d{2})$/);
}

// Последний день месяца: "2026-10" -> "2026-10-31"
function конецМесяца(месяц) {
  const m = месяцыПроверка(месяц);
  if (!m) return "9999-12-31";
  const y = Number(m[1]), mo = Number(m[2]);
  const lastDay = new Date(y, mo, 0).getDate(); // день 0 следующего месяца
  return `${месяц}-${String(lastDay).padStart(2, "0")}`;
}

// Дата через месяц с тем же днём: 2026-10-17 -> 2026-11-17
// (31-е число в месяце без 31-го -> крайний день месяца)
function addMonthIso(iso) {
  const p = String(iso || "").split("-").map(Number);
  if (p.length !== 3 || !p[0]) return null;
  const [y, m, d] = p;
  const newMonth = m === 12 ? 1 : m + 1;
  const newYear = m === 12 ? y + 1 : y;
  const lastDay = new Date(newYear, newMonth, 0).getDate();
  const day = Math.min(d, lastDay);
  return `${newYear}-${String(newMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// Свободный остаток на конец месяца (по спецификации):
// начальный остаток − уплачено в периоде + доходы до конца месяца (вкл.)
// − планируемые платежи до конца месяца (вкл.)
function computeRemainderToEnd(data, месяцIso) {
  const конец = конецМесяца(месяцIso);
  const начало = (Number(data["настройки"]["начальный_остаток"]) || 0)
    - (Number(data["настройки"]["уплачено_в_периоде"]) || 0);
  const доходы = data["доходы"]
    .filter(x => !isoOrNull(x["дата"]) || isoOrNull(x["дата"]) <= конец)
    .reduce((s, x) => s + (Number(x["сумма"]) || 0), 0);
  const платежи = data["кредиты"]
    .filter(c => c["статус"] === "Ожидается" && isoOrNull(c["дата_платежа"]) && c["дата_платежа"] <= конец)
    .reduce((s, c) => s + (c["сумма_к_оплате"] || 0), 0);
  return начало + доходы - платежи;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isoOrNull(v) {
  if (!v) return null;
  const s = String(v).trim();
  // ДД.ММ.ГГГГ -> ГГГГ-ММ-ДД (и ДД.ММ.ГГ -> 20ГГ)
  const m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  // ДД/ММ/ГГГГ
  const sl = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (sl) return `${sl[3]}-${sl[2].padStart(2, "0")}-${sl[1].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// Правдоподобная дата: 2000–2100, месяц 01–12, день существующий в календаре
// (31.02 и месяц 13 — мусорные опечатки, сбрасываются в null).
function plausibleDate(iso) {
  if (!iso) return null;
  const s = String(iso);
  const y = Number(s.slice(0, 4)), mo = Number(s.slice(5, 7)), d = Number(s.slice(8, 10));
  if (!(y >= 2000 && y <= 2100)) return null;
  if (!(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) return null;
  // календарная проверка: 31.04, 30.02 и т.п. не существуют
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) ? iso : null;
}

// Содержательная строка кредита должна иметь что-то кроме названия банка:
// долг, оплату, даты или комментарий. Обнулённые строки (долг 0, оплата 0,
// без дат и комментариев) считаются пустыми и удаляются автоматически.
function isEmptyCredit(c) {
  const безСумм = (c["общий_долг"] == null || c["общий_долг"] === 0)
    && (c["сумма_к_оплате"] == null || c["сумма_к_оплате"] === 0);
  return безСумм
    && !c["дата_грейса"]
    && !c["дата_платежа"]
    && !String(c["комментарий"] || "").trim();
}

function guessPeriod(d) {
  const dates = [].concat(
    d["доходы"].map(x => x["дата"]).filter(Boolean),
    d["кредиты"].map(c => c["дата_платежа"]).filter(Boolean)
  ).sort();
  return dates.length ? dates[0].slice(0, 7) : new Date().toISOString().slice(0, 7);
}

// --- Форматирование ------------------------------------------

function fmtMoney(n) {
  if (n === null || n === undefined || n === "") return "";
  const neg = n < 0;
  const s = Math.round(Math.abs(n)).toLocaleString("ru-RU");
  return (neg ? "−" : "") + s;
}

function fmtDate(iso) {
  if (!iso) return "";
  const p = iso.split("-");
  return p.length === 3 ? `${p[2]}.${p[1]}.${p[0]}` : iso;
}

// --- Расчёт очерёдности и прогноза ---------------------------

// Логика (по спецификации Excel-календаря):
//  старт = начальный_остаток − уплачено_в_периоде (деньги уже потрачены);
//  доходы приходят к своей дате; платежи «Ожидается» списываются по датам;
//  ушли в минус -> дефицит. Оплаченные платежи в прогоне не участвуют:
//  их суммы уже учтены через уплачено_в_периоде.
function computeSchedule(data) {
  const начало = (Number(data["настройки"]["начальный_остаток"]) || 0)
    - (Number(data["настройки"]["уплачено_в_периоде"]) || 0);

  const платежи = data["кредиты"]
    .filter(c => c["статус"] === "Ожидается" && isoOrNull(c["дата_платежа"]) && (c["сумма_к_оплате"] || 0) > 0)
    .map(c => ({
      кредит: c,
      банк: c["банк"],
      дата: c["дата_платежа"],
      сумма: c["сумма_к_оплате"] || 0,
      комментарий: c["комментарий"],
      уплачен: false
    }))
    .sort((a, b) => a.дата.localeCompare(b.дата) || a.кредит["ид"] - b.кредит["ид"]);

  // Доходы без даты считаем пришедшими до первого платежа периода
  // (к датам по доходам не привязываемся).
  let balance = начало + data["доходы"]
    .filter(x => !isoOrNull(x["дата"]))
    .reduce((s, x) => s + (Number(x["сумма"]) || 0), 0);

  const доходыСДатой = data["доходы"]
    .filter(x => isoOrNull(x["дата"]))
    .map(x => ({ ...x, дата: x["дата"] }))
    .sort((a, b) => a.дата.localeCompare(b.дата));

  let incIdx = 0;

  for (const p of платежи) {
    p["остаток_до"] = balance;
    while (incIdx < доходыСДатой.length && доходыСДатой[incIdx].дата <= p.дата) {
      balance += доходыСДатой[incIdx]["сумма"];
      incIdx++;
    }
    p["пришло_к_дате"] = balance - p["остаток_до"];
    balance -= p.сумма;
    p["остаток_после"] = balance;
    p["дефицит"] = balance < 0;
    p["не_хватает"] = p["дефицит"] ? -balance : 0;
  }

  // Очередь = план платежей (для обёрток UI — совпадает со списком прогонов)
  const очередьПлатежей = платежи;

  const общий_долг = data["кредиты"]
    .filter(c => c["статус"] !== "Закрыт")
    .reduce((s, c) => s + (c["общий_долг"] || 0), 0);

  const месяц = data["настройки"]["период"];
  // «К оплате» — план (сколько ЕЩЁ платить), оплаченные уже в уплачено_в_периоде
  const к_оплате_за_период = платежи
    .filter(p => p.дата.startsWith(месяц))
    .reduce((s, p) => s + p.сумма, 0);

  const ближайший = платежи.length ? платежи[0] : null;
  const банки_с_дефицитом = [...new Set(платежи.filter(p => p.дефицит).map(p => p.банк))];

  // Порядковый номер кредита в очереди (для отображения в таблице)
  const очередь = {};
  платежи.forEach((p, i) => { очередь[p.кредит["ид"]] = i + 1; });

  return { платежи, очередьПлатежей, общий_долг, к_оплате_за_период, ближайший, банки_с_дефицитом, очередь };
}

// Конвертация формата «Лист3» (выгрузка из Excel) в схему 1
function convertSheet3(raw) {
  const d = JSON.parse(JSON.stringify(EMPTY_DATA));
  d["настройки"]["начальный_остаток"] = 0;
  if (raw["зарплата"]) {
    d["доходы"].push({ "название": "Зарплата", "сумма": Number(raw["зарплата"]) || 0, "дата": null });
  }
  (raw["банки"] || []).forEach((b, i) => {
    d["кредиты"].push({
      "ид": i + 1,
      "банк": b["банк"] || "Банк" + (i + 1),
      "общий_долг": numOrNull(b["общий_долг"]),
      "дата_грейса": isoOrNull(b["дата_грейса"]),
      "сумма_к_оплате": numOrNull(b["сумма_к_оплате"]),
      "дата_платежа": isoOrNull(b["дата_платежа"]),
      // статус сохраняем как есть: normalizeData уберёт «Закрыт» (устаревший)
      "статус": b["статус"],
      "комментарий": ""
    });
  });
  return d;
}

// ============================================================
// Пакетный ввод из внешнего CSV-файла
// Формат финализируется; колонки распознаются по синонимам,
// список легко дополнить в SYNONYM_MAP.
// ============================================================

const SYNONYM_MAP = {
  "банк":           ["банк", "карта", "карта / кредит", "карта/кредит", "кредит", "организация", "наименование"],
  "общий_долг":     ["общий долг", "общая долг", "долг", "задолженность", "общая задолженность"],
  "дата_грейса":    ["дата грейса", "грейс", "грейс-период", "окончание грейса", "льготный период"],
  "сумма_к_оплате": ["сумма к оплате", "сумма", "обязательный платеж", "обязательный платёж", "платеж", "платёж", "к оплате"],
  "дата_платежа":   ["дата платежа", "дата оплаты", "дата платежа ", "оплатить до", "дата списания"],
  "статус":         ["статус", "состояние"],
  "комментарий":    ["комментарий", "примечание", "note", "коммент"],
  "категория":      ["категория", "статья", "статья расхода"]
};

function normHeader(h) {
  return String(h).toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
}

function fieldForHeader(h) {
  const n = normHeader(h);
  for (const [field, syns] of Object.entries(SYNONYM_MAP)) {
    if (syns.some(s => n === s)) return field;
  }
  // нестрогое совпадение (подстрока)
  for (const [field, syns] of Object.entries(SYNONYM_MAP)) {
    if (syns.some(s => n.includes(s))) return field;
  }
  return null;
}

function parseMoney(v) {
  if (v === undefined || v === null) return null;
  const digits = String(v).replace(/[\s ]/g, "").replace(",", ".").replace(/[^\d.-]/g, "");
  if (!digits || digits === "-" || digits === ".") return null;
  return numOrNull(digits);
}

function statusFromText(t) {
  const s = normHeader(t);
  if (!s) return "Ожидается";
  if (s.includes("закр")) return "Закрыт";
  if (s.includes("оплач") || s.includes("выполнен")) return "Оплачено";
  return "Ожидается";
}

function splitCsvLine(line, delim) {
  const out = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
      else inQ = !inQ;
    } else if (ch === delim && !inQ) { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function detectDelimiter(line) {
  const cand = [";", "\t", ","];
  let best = ";", bestN = -1;
  for (const d of cand) {
    const esc = d === "\t" ? "\\t" : "\\" + d;
    const n = (line.match(new RegExp(esc, "g")) || []).length;
    if (n > bestN) { bestN = n; best = d; }
  }
  return best;
}

// text -> { "кредиты": [...], "ошибки": [...], "незнакомые_колонки": [...] }
function parseCsvPayments(text) {
  const lines = String(text).replace(/^﻿/, "").split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { "кредиты": [], "ошибки": ["Файл пуст"] };

  const delim = detectDelimiter(lines[0]);
  const headers = splitCsvLine(lines[0], delim).map(normHeader);
  const map = headers.map(h => fieldForHeader(h));

  const незнакомые = headers
    .filter(h => h && map[headers.indexOf(h)] === null)
    .map(h => h);
  const ошибки = [];
  const кредиты = [];
  let id = creditMaxId() || 0;

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delim);
    const row = {};
    cells.forEach((cell, j) => { if (map[j]) row[map[j]] = cell; });
    const банк = String(row["банк"] || "").trim();
    if (!банк) { ошибки.push(`Строка ${i + 1}: нет названия банка — пропущена`); continue; }
    const статус = statusFromText(row["статус"]);
    const долг = parseMoney(row["общий_долг"]);
    const оплата = parseMoney(row["сумма_к_оплате"]);
    if (долг == null && оплата == null && !row["дата_платежа"] && !row["дата_грейса"]) {
      ошибки.push(`Строка ${i + 1}: «${банк}» — нет долга, оплаты и дат — пропущена`);
      continue;
    }
    id++;
    кредиты.push({
      "ид": id,
      "банк": банк,
      "общий_долг": долг,
      "дата_грейса": plausibleDate(isoOrNull(row["дата_грейса"])),
      "сумма_к_оплате": оплата,
      "дата_платежа": plausibleDate(isoOrNull(row["дата_платежа"])),
      "статус": статус,
      "комментарий": String(row["комментарий"] || "").trim(),
      "категория": null,
      "источник": null
    });
  }
  return { "кредиты": кредиты, "ошибки": ошибки, "незнакомые_колонки": незнакомые };
}

function creditMaxId() {
  if (typeof DATA === "undefined" || !DATA) return 0;
  return DATA["кредиты"].reduce((m, c) => Math.max(m, Number(c["ид"]) || 0), 0);
}

// --- Выгрузка в календарь (формат ICS — импорт в Google Календарь) ---
function datePlusDayIso(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

function icalEsc(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/[,;]/g, c => "\\" + c).replace(/\n/g, "\\n");
}

// платежи — результат computeSchedule()["платежи"]
function buildIcs(платежи) {
  const now = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PayCalendar//RU", "CALSCALE:GREGORIAN"];
  for (const p of платежи) {
    if (!p.дата) continue;
    const d = p.дата.replace(/-/g, "");
    lines.push(
      "BEGIN:VEVENT",
      `UID:pc-${p.кредит["ид"]}-${p.дата}@paycalendar`, // стабилен: повторный импорт обновит, а не задублирует
      `DTSTAMP:${now}`,
      `DTSTART;VALUE=DATE:${d}`,
      `DTEND;VALUE=DATE:${datePlusDayIso(p.дата).replace(/-/g, "")}`,
      `SUMMARY:${icalEsc(`${p.банк || "Платёж"} — оплата ${fmtMoney(p.сумма)} руб.`)}`,
      "DESCRIPTION:" + icalEsc(
        `Общий долг: ${fmtMoney(p.кредит["общий_долг"])} руб.`
        + (p.комментарий ? `; ${p.комментарий}` : "")
      ),
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
