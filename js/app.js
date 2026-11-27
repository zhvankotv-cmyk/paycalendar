"use strict";

// ============================================================
// Приложение «Платёжный календарь»
// Данные: localStorage (мгновенно) + GitHub (кнопками или автоматически)
// ============================================================

let DATA = null;        // текущие данные (схема 1)
let SCHEDULE = null;    // последний рассчитанный прогноз
const $ = sel => document.querySelector(sel);

// ---------- Инициализация ------------------------------------

document.addEventListener("DOMContentLoaded", async () => {
  // Приоритет: localStorage -> вшитые демо-данные (js/seed-data.js) -> пустая схема.
  // Пустая таблица в localStorage (от старого запуска) не должна скрывать демо-данные.
  DATA = loadLocal();
  if (!DATA || (!DATA["кредиты"].length && !DATA["доходы"].length)) {
    DATA = window.PC_SEED ? normalizeData(window.PC_SEED) : normalizeData({});
  }
  fillSyncPanel(loadSyncConfig());

  $("#month").addEventListener("change", () => {
    const старый = DATA["настройки"]["период"];
    DATA["настройки"]["период"] = $("#month").value;
    if (старый !== DATA["настройки"]["период"]) {
      // Наступил новый период: счётчик «Уплачено в периоде» относится к
      // предыдущему месяцу — сбрасывается (аналог G2 в Excel на новом листе).
      DATA["настройки"]["уплачено_в_периоде"] = 0;
    }
    touchData(false);
    renderAll();
  });
  $("#startBalance").addEventListener("input", () => {
    DATA["настройки"]["начальный_остаток"] = numOrNull($("#startBalance").value) || 0;
    touchData();
  });
  $("#paidPeriod").addEventListener("input", () => {
    DATA["настройки"]["уплачено_в_периоде"] = numOrNull($("#paidPeriod").value) || 0;
    renderComputed();
    touchData();
  });
  $("#btnAdd").addEventListener("click", () => {
    DATA["кредиты"].push({
      "ид": nextId(), "банк": "", "общий_долг": null, "дата_грейса": null,
      "сумма_к_оплате": null, "дата_платежа": null, "статус": "Ожидается", "комментарий": ""
    });
    renderTable();
    touchData();
    // фокус в первую ячейку новой строки
    const rows = $("#table tbody").querySelectorAll("tr");
    const last = rows[rows.length - 1];
    if (last) last.querySelector("input").focus();
  });
  $("#btnSyncSave").addEventListener("click", () => syncSave(false));
  $("#btnSyncLoad").addEventListener("click", syncLoad);
  $("#btnAddIncome").addEventListener("click", () => {
    DATA["доходы"].push({ "название": "", "сумма": 0, "дата": null });
    renderIncomes();
    renderComputed();
    touchData();
  });
  $("#btnAdjustIncome").addEventListener("click", adjustIncomeToBalance);

  $("#btnDemo").addEventListener("click", () => {
    if (!window.PC_SEED) { syncStatus("Демо-данные не загружены (нет js/seed-data.js или js/demo-data.js)", true); return; }
    if (!confirm("Заменить все данные на демонстрационный набор (вымышленные цифры)? Текущие записи будут потеряны.")) return;
    DATA = normalizeData(window.PC_SEED);
    saveLocal(DATA);
    renderAll();
    syncStatus("Загружены демо-данные ✓", false);
  });
  $("#btnExportJson").addEventListener("click", exportJson);
  $("#btnExportCsv").addEventListener("click", exportCsv);
  $("#btnIcs").addEventListener("click", exportIcs);
  $("#btnImport").addEventListener("click", () => $("#fileImport").click());
  $("#fileImport").addEventListener("change", importFile);

  // Сворачиваемая панель настроек синхронизации
  $("#syncPanel").addEventListener("change", () => {
    const cfg = collectSyncConfig();
    saveSyncConfig(cfg);
  });

  renderAll();
});

function nextId() {
  const max = DATA["кредиты"].reduce((m, c) => Math.max(m, Number(c["ид"]) || 0), 0);
  return max + 1;
}

// ---------- Сохранение изменений -----------------------------

let saveTimer = null;
function touchData(scheduleRemote = true) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    // Автоочистка пустых/обнулённых строк — но не в момент, когда пользователь
    // находится прямо в ячейке таблицы (иначе новая строка исчезнет под ним)
    const active = document.activeElement;
    const editingTable = active && $("#table").contains(active);
    let removed = false;
    if (!editingTable) {
      const before = DATA["кредиты"].length;
      DATA["кредиты"] = DATA["кредиты"].filter(c => !isEmptyCredit(c));
      removed = DATA["кредиты"].length !== before;
    }
    saveLocal(DATA);
    if (removed) renderTable();
    const cfg = loadSyncConfig();
    if (scheduleRemote && cfg.auto && syncConfigReady(cfg)) {
      clearTimeout(touchData.remoteTimer);
      touchData.remoteTimer = setTimeout(() => syncSave(true), 4000);
    }
  }, 400);
}

// ---------- Рендер -------------------------------------------

function renderAll() {
  $("#month").value = DATA["настройки"]["период"] || "";
  $("#startBalance").value = DATA["настройки"]["начальный_остаток"] || 0;
  $("#paidPeriod").value = DATA["настройки"]["уплачено_в_периоде"] || 0;
  renderTable();
  renderIncomes();
  renderComputed();
}

// Пересчитать и обновить зависимые блоки (таблица не перерисовывается,
// чтобы не терять фокус при вводе)
function renderComputed() {
  SCHEDULE = computeSchedule(DATA);
  const месяц = DATA["настройки"]["период"] || "";

  renderTotals();
  // Очередь — только планируемые (не уплаченные) платежи месяца
  renderQueueList($("#queue"), SCHEDULE["очередьПлатежей"].filter(p => p.дата.startsWith(месяц)));
  // Календарь — все платежи месяца: уплаченные отображаются серым с зачёркиванием
  renderCalendarGrid(
    $("#calendar"), месяц,
    SCHEDULE["платежи"].filter(p => p.дата.startsWith(месяц)),
    DATA["настройки"]["начальный_остаток"],
    DATA["доходы"]
  );
}

function renderTotals() {
  const s = SCHEDULE;
  const t = $("#totals");
  const месяц = DATA["настройки"]["период"] || "";
  const след = nextMonth(месяц);
  const к_следующему = s["платежи"]
    .filter(p => p.дата.startsWith(след))
    .reduce((sum, p) => sum + p.сумма, 0);
  // Плитки остатка всегда по ВЫБРАННОМУ месяцу и месяцу+1 — не «плавают»
  // при переносе дат платежей автопродлением
  const остаток1 = месяц ? computeRemainderToEnd(DATA, месяц) : null;
  const остаток2 = след ? computeRemainderToEnd(DATA, след) : null;

  const cards = [
    {
      cls: s["банки_с_дефицитом"].length ? "card-bad" : "card-ok",
      top: s["банки_с_дефицитом"].length ? "⛔ Есть разрывы" : "✓ Прогноз без разрывов",
      bot: s["банки_с_дефицитом"].length ? esc(s["банки_с_дефицитом"].join(", ")) : "Все платежи покрываются остатком"
    },
    {
      top: "Ближайший платёж",
      bot: s["ближайший"] ? fmtDate(s["ближайший"].дата) + " · " + esc(s["ближайший"].банк) + " · " + fmtMoney(s["ближайший"].сумма) : "—"
    },
    {
      top: "К оплате за " + esc(monthTitle(месяц)),
      bot: fmtMoney(s["к_оплате_за_период"])
    },
    {
      top: "К оплате за " + (след ? esc(monthTitle(след)) : "след. месяц"),
      bot: fmtMoney(к_следующему)
    },
    {
      top: "Общий долг по кредитам",
      bot: fmtMoney(s["общий_долг"])
    },
    {
      cls: остаток1 !== null && остаток1 < 0 ? "card-bad" : "",
      top: "Свободный остаток на конец " + (месяц ? esc(monthTitle(месяц)) : "периода"),
      bot: остаток1 === null ? "—" : fmtMoney(остаток1)
    },
    {
      cls: остаток2 !== null && остаток2 < 0 ? "card-bad" : "",
      top: "Свободный остаток на конец " + (след ? esc(monthTitle(след)) : "след. месяца"),
      bot: остаток2 === null ? "—" : fmtMoney(остаток2)
    }
  ];

  t.innerHTML = cards.map(c =>
    `<div class="card ${c.cls || ""}">
       <div class="card-top">${c.top}</div>
       <div class="card-bot">${c.bot}</div>
     </div>`).join("");
}

function monthTitle(месяц) {
  const m = месяцыПроверка(месяц);
  return m ? MONTH_NAMES[Number(m[2]) - 1] + " " + m[1] : "период";
}

function renderTable() {
  const tbody = $("#table tbody");
  const период = DATA["настройки"]["период"];
  const очередь = computeSchedule(DATA)["очередь"];
  tbody.innerHTML = "";

  DATA["кредиты"].forEach(c => {
    const tr = document.createElement("tr");
    tr.dataset.id = c["ид"];
    if (c["статус"] === "Оплачено") tr.classList.add("row-paid");

    const order = очередь[c["ид"]];
    tr.appendChild(tdStatic(order ? "#" + order : "—", "col-order"));

    tr.appendChild(tdInput(c, "банк", "text", "Название банка / карты"));
    tr.appendChild(tdInput(c, "общий_долг", "number", "долг"));
    tr.appendChild(tdInput(c, "дата_грейса", "date", ""));
    tr.appendChild(tdInput(c, "сумма_к_оплате", "number", "оплата"));
    tr.appendChild(tdInput(c, "дата_платежа", "date", ""));

    // Статус
    const tdS = document.createElement("td");
    const sel = document.createElement("select");
    STATUSES.forEach(s => {
      const opt = document.createElement("option");
      opt.value = s; opt.textContent = s;
      sel.appendChild(opt);
    });
    sel.value = c["статус"];
    sel.addEventListener("change", () => handleStatusChange(c, sel));
    tdS.appendChild(sel);
    tr.appendChild(tdS);

    // Чек-бокс «Повтор»: одинаковый ежемесячный платёж (перед комментарием)
    const tdP = document.createElement("td");
    const chk = document.createElement("input");
    chk.type = "checkbox";
    chk.checked = Boolean(c["повторяющийся"]);
    chk.title = "Одинаковый ежемесячный платёж: при возврате в «Ожидается» сумма и дата (+1 месяц) проставятся автоматически";
    chk.addEventListener("change", () => {
      c["повторяющийся"] = chk.checked;
      if (chk.checked && (c["сумма_к_оплате"] || 0) > 0) {
        c["ежемесячный_платёж"] = c["сумма_к_оплате"];
      }
      touchData();
    });
    tdP.appendChild(chk);
    tr.appendChild(tdP);

    tr.appendChild(tdInput(c, "комментарий", "text", "комментарий"));

    // Удалить
    const tdD = document.createElement("td");
    const btn = document.createElement("button");
    btn.className = "btn-del";
    btn.title = "Удалить строку";
    btn.textContent = "✕";
    btn.addEventListener("click", () => {
      if (!confirm(`Удалить «${c["банк"] || "без названия"}»?`)) return;
      DATA["кредиты"] = DATA["кредиты"].filter(x => x["ид"] !== c["ид"]);
      renderTable();
      renderComputed();
      touchData();
    });
    tdD.appendChild(btn);
    tr.appendChild(tdD);

    tbody.appendChild(tr);
  });
}

function tdStatic(text, cls) {
  const td = document.createElement("td");
  td.className = cls;
  td.textContent = text;
  return td;
}

function tdInput(кредит, field, type, placeholder) {
  const td = document.createElement("td");
  let inp;
  if (type === "date") {
    inp = maskedDateInput(кредит, field, () => {
      // Дата введена полностью: пересортировка строк по возрастанию даты
      sortCredits(DATA);
      renderTable();
      focusCell(кредит["ид"], field);
    });
  } else {
    inp = document.createElement("input");
    inp.type = type;
    if (placeholder) inp.placeholder = placeholder;
    const raw = кредит[field];
    inp.value = raw === null || raw === undefined ? "" : raw;
    inp.dataset.field = field;
    inp.addEventListener("input", () => {
      кредит[field] = type === "number" ? numOrNull(inp.value) : (inp.value || null);
      renderComputed();
      touchData();
    });
    // Ввод суммы в строке со статусом «Оплачено»: строка возвращается в план,
    // дата платежа переносится на следующий месяц после оплаченной.
    if (field === "сумма_к_оплате") {
      inp.addEventListener("change", () => {
        const сумма = numOrNull(inp.value);
        if (кредит["статус"] === "Оплачено" && сумма > 0 && кредит["дата_платежа"]) {
          const банкН = кредит["банк"] || "строка";
          if (maybeВозвратУплаченного(кредит, банкН)) {
            renderComputed();
          }
          if (кредит["повторяющийся"]) кредит["ежемесячный_платёж"] = сумма;
          кредит["статус"] = "Ожидается";
          кредит["дата_платежа"] = addMonthIso(кредит["дата_платежа"]);
          syncStatus(`«${банкН}» возвращен в план: дата платежа теперь ${fmtDate(кредит["дата_платежа"])}`, false);
          renderTable();
          renderComputed();
          touchData();
          focusCell(кредит["ид"], "сумма_к_оплате");
        }
      });
    }
  }
  td.appendChild(inp);
  return td;
}

// Текстовая маска даты ДД.ММ.ГГГГ: цифры раскладываются с точками,
// полная дата валидируется (год >4 знаков и прочий мусор — сброс), неполная при уходе — сброс.
function maskedDateInput(obj, field, onCommit) {
  const inp = document.createElement("input");
  inp.inputMode = "numeric";
  inp.placeholder = "ДД.ММ.ГГГГ";
  inp.title = "Ввод цифрами: 21052026 → 21.05.2026";
  inp.dataset.field = field;
  inp.value = obj[field] ? fmtDate(obj[field]) : "";

  inp.addEventListener("input", () => {
    const digits = inp.value.replace(/\D/g, "").slice(0, 8);
    inp.value = maskDateText(digits);
    if (!digits.length) {
      if (obj[field]) { obj[field] = null; renderComputed(); touchData(); }
      return;
    }
    if (digits.length === 8) {
      const parsed = parseMaskedDate(inp.value);
      if (parsed.state === "ok") {
        if (obj[field] !== parsed.iso) {
          obj[field] = parsed.iso;
          renderComputed();
          touchData();
          if (onCommit) onCommit();
        }
      } else {
        obj[field] = null;
        renderComputed();
        touchData();
        flashInvalid(inp);
      }
    } else {
      obj[field] = null;
      renderComputed();
      touchData();
    }
  });
  inp.addEventListener("blur", () => {
    const digits = inp.value.replace(/\D/g, "");
    // Сброс при уходе: неполная дата или полная, но невалидная (мусор, месяц >12, год вне 2000–2100)
    if (digits.length && (digits.length < 8 || parseMaskedDate(inp.value).state !== "ok")) {
      inp.value = "";
      obj[field] = null;
      flashInvalid(inp);
      renderComputed();
      touchData();
    }
  });
  return inp;
}

// Возврат фокуса в ячейку после пересортировки таблицы
function focusCell(ид, field) {
  if (ид === null || ид === undefined) return;
  const row = document.querySelector(`#table tbody tr[data-id="${ид}"]`);
  const inp = row && row.querySelector(`input[data-field="${field}"]`);
  if (inp) {
    inp.focus();
    // setSelectionRange不支持 input[type=number] — курсор только в текстовых полях
    if (inp.type === 'text') inp.setSelectionRange(inp.value.length, inp.value.length);
  }
}

// Короткая красная подмена некорректной ячейки
function flashInvalid(inp) {
  inp.classList.add("invalid");
  setTimeout(() => inp.classList.remove("invalid"), 1200);
}

// Дополнительные доходы — упрощённый редактор (строка «Название | сумма | дата»)
function renderIncomes() {
  const wrap = $("#incomes");
  wrap.innerHTML = "";
  DATA["доходы"].forEach((x, i) => {
    const div = document.createElement("div");
    div.className = "income-row";
    const name = document.createElement("input");
    name.type = "text"; name.placeholder = "Доход"; name.value = x["название"];
    name.addEventListener("input", () => { x["название"] = name.value; touchData(); });

    const sum = document.createElement("input");
    sum.type = "number"; sum.placeholder = "Сумма"; sum.value = x["сумма"];
    sum.addEventListener("input", () => { x["сумма"] = numOrNull(sum.value) || 0; renderComputed(); touchData(); });

    const date = document.createElement("input");
    date.type = "date"; date.value = x["дата"] || ""; date.title = "Необязательно: без даты доход учитывается до первого платежа периода";
    const validateIncomeDate = () => {
      if (!date.value) { x["дата"] = null; renderComputed(); touchData(); return; }
      if (!plausibleDate(date.value)) { x["дата"] = null; date.value = ""; flashInvalid(date); renderComputed(); touchData(); }
    };
    date.addEventListener("input", () => { if (date.value) validateIncomeDate(); });
    date.addEventListener("change", validateIncomeDate);

    const del = document.createElement("button");
    del.className = "btn-del"; del.textContent = "✕";
    del.addEventListener("click", () => { DATA["доходы"].splice(i, 1); renderIncomes(); renderComputed(); touchData(); });

    div.append(name, sum, date, del);
    wrap.appendChild(div);
  });
}

// Статусы: «Оплачено» — долг уменьшается на сумму оплаты; при погашении
// (долг 0) строка удаляется. Отдельного статуса «Закрыт» нет.

// При откате «Оплачено» → «Ожидается»: спрашиваем про вычтенные деньги.
// OK (по умолчанию) — платёж РЕАЛЬНО совершён, вычет остаётся;
// Отмена — платёж ошибочен: деньги возвращаются в остаток,
// общий долг возвращается к значению до платежа (платежа не было).
// Возвращает true, если деньги возвращены.
function maybeВозвратУплаченного(c, банк) {
  const вычтено = Number(c["уплачено_последняя"]) || 0;
  if (вычтено <= 0) return false;
  const совершен = confirm(
    `«${банк}»: из свободного остатка вычтено ${fmtMoney(вычтено)}.\n\n` +
    `Платёж РЕАЛЬНО совершен?\n` +
    `OK — платёж совершён, вычет остаётся\n` +
    `Отмена — платёж ошибочен: вернуть ${fmtMoney(вычтено)} в остаток и в долг`
  );
  if (совершен) return false;
  откатитьОплату(c, DATA);
  syncStatus(`Возврат: +${fmtMoney(вычтено)} в свободный остаток, долг восстановлен (уплачено в периоде: ${fmtMoney(DATA["настройки"]["уплачено_в_периоде"])})`, false);
  $("#paidPeriod").value = DATA["настройки"]["уплачено_в_периоде"] || 0;
  return true;
}
function handleStatusChange(c, sel) {
  const новый = sel.value;
  const банк = c["банк"] || "без названия";

  if (новый === "Оплачено" && c["статус"] === "Ожидается") {
    const оплата = c["сумма_к_оплате"] || 0;
    if (оплата > 0 && !confirm(`Уменьшить общий долг «${банк}» на ${fmtMoney(оплата)}? Сумма уйдёт в «Уплачено в периоде».`)) {
      sel.value = c["статус"];
      return;
    }
    const res = applyPaidStatus(c, DATA);
    $("#paidPeriod").value = DATA["настройки"]["уплачено_в_периоде"] || 0;
    // Долг стал 0 → кредит полностью погашен, строка убирается из списка
    if (res.погашенПолностью) {
      DATA["кредиты"] = DATA["кредиты"].filter(x => x["ид"] !== c["ид"]);
      syncStatus(`«${банк}» полностью погашен (долг 0) — строка убрана из списка; уплачено в периоде: ${fmtMoney(DATA["настройки"]["уплачено_в_периоде"])}`, false);
    } else {
      if (res.оплата > 0) {
        syncStatus(`Долг «${банк}» уменьшен на ${fmtMoney(res.оплата)} → ${fmtMoney(c["общий_долг"])}. Сумму к оплате заполните заново к новой дате.`, false);
      }
    }
    renderTable();
    renderComputed();
    touchData();
    return;
  }

  if (новый === "Ожидается" && c["статус"] === "Оплачено") {
    // Деньги, вычтенные этой строкой при оплате: вернуть, если платежа не было
    if (maybeВозвратУплаченного(c, банк)) {
      renderComputed();
    }
    // Обратный переход: повторяющийся платёж продлевается автоматически
    // (сумма = ежемесячный платёж, дата = +1 месяц); иначе заполняется вручную.
    const автоПродление = revertPaidStatus(c);
    if (автоПродление) {
      syncStatus(`«${банк}» продлён автоматически: ${fmtDate(c["дата_платежа"])} на ${fmtMoney(c["сумма_к_оплате"])} (поправьте «Уплачено в периоде», если платёж не совершался)`, false);
    } else {
      syncStatus(`«${банк}» снова в плане: заполните сумму и дату следующего платежа.`, false);
    }
    renderTable();
    renderComputed();
    touchData();
    focusCell(c["ид"], автоПродление ? "дата_платежа" : "сумма_к_оплате");
    return;
  }

  c["статус"] = новый;
  renderTable();
  renderComputed();
  touchData();
}

// Корректировка дохода под целевой свободный остаток:
// добавляет/обновляет запись дохода «Корректировка» на разницу.
function adjustIncomeToBalance() {
  const месяц = DATA["настройки"]["период"];
  const текущий = computeRemainderToEnd(DATA, месяц);
  const ввод = window.prompt(
    `Свободный остаток на конец ${monthTitle(месяц) || "периода"} сейчас: ${fmtMoney(текущий)}\n\nВведите целевой свободный остаток:`,
    String(текущий)
  );
  if (ввод === null) return;
  const цель = parseMoney(ввод);
  if (цель === null) { syncStatus("Корректировка отменена: введите число", true); return; }
  const diff = цель - текущий;
  if (diff === 0) { syncStatus("Остаток уже совпадает с целевым", false); return; }
  const корр = DATA["доходы"].find(x => x["название"] === "Корректировка");
  if (корр) {
    корр["сумма"] = (Number(корр["сумма"]) || 0) + diff;
  } else {
    DATA["доходы"].push({ "название": "Корректировка", "сумма": diff, "дата": null });
  }
  renderIncomes();
  renderComputed();
  touchData();
  syncStatus(`Доход скорректирован на ${diff > 0 ? "+" : ""}${fmtMoney(diff)} → остаток на конец ${monthTitle(месяц)}: ${fmtMoney(цель)}`, false);
}

// ---------- Синхронизация ------------------------------------

function fillSyncPanel(cfg) {
  $("#syncOwner").value = cfg.owner || "";
  $("#syncRepo").value = cfg.repo || "";
  $("#syncPath").value = cfg.path || "payments.json";
  $("#syncBranch").value = cfg.branch || "";
  $("#syncToken").value = cfg.token || "";
  $("#syncAuto").checked = Boolean(cfg.auto);
}

function collectSyncConfig() {
  return {
    owner: $("#syncOwner").value.trim(),
    repo: $("#syncRepo").value.trim(),
    path: $("#syncPath").value.trim() || "payments.json",
    branch: $("#syncBranch").value.trim() || "",
    token: $("#syncToken").value.trim(),
    auto: $("#syncAuto").checked
  };
}

function syncStatus(msg, isError) {
  const el = $("#syncStatus");
  el.textContent = msg;
  el.classList.toggle("error", Boolean(isError));
}

async function syncLoad() {
  const btn = $("#btnSyncLoad");
  btn.disabled = true;
  syncStatus("Загрузка…");
  try {
    const cfg = collectSyncConfig();
    saveSyncConfig(cfg);
    if (!syncConfigReady(cfg)) throw new Error("Заполните owner/repo/path/токен");
    const text = await ghLoad(cfg);
    if (text === null) throw new Error("Файл в репозитории не найден (его создаст первая выгрузка)");
    const raw = JSON.parse(text);
    DATA = raw["банки"] ? normalizeData(convertSheet3(raw)) : normalizeData(raw);
    saveLocal(DATA);
    renderAll();
    renderIncomes();
    syncStatus(`Загружено ${new Date().toLocaleTimeString("ru-RU")} ✓`, false);
  } catch (e) {
    syncStatus("Ошибка: " + e.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function syncSave(quiet) {
  if (!quiet) syncStatus("Сохранение…");
  try {
    const cfg = collectSyncConfig();
    saveSyncConfig(cfg);
    if (!syncConfigReady(cfg)) throw new Error("Заполните owner/repo/path/токен");
    await ghSave(cfg, JSON.stringify(DATA, null, 2));
    syncStatus(`Сохранено в GitHub ${new Date().toLocaleTimeString("ru-RU")} ✓`, false);
    if (!quiet) return;
  } catch (e) {
    if (quiet) syncStatus("Автосохранение: " + e.message, true);
    else syncStatus("Ошибка: " + e.message, true);
  }
}

// ---------- Импорт / экспорт --------------------------------

function exportJson() {
  download(`${fileNameBase()}.json`, JSON.stringify(DATA, null, 2), "application/json");
}

function exportCsv() {
  // Разделитель «;» и BOM — чтобы открывалось в русском Excel
  const lines = [["№", "Банк", "Общий долг", "Дата грейса", "Сумма к оплате", "Дата платежа", "Статус", "Комментарий"]];
  (SCHEDULE ? SCHEDULE["платежи"] : []).forEach((p, i) => {
    lines.push([i + 1, p.банк, p.кредит["общий_долг"] ?? "", fmtDate(p.кредит["дата_грейса"]), p.сумма, fmtDate(p.дата), p.кредит["статус"], p.комментарий]);
  });
  const csv = "﻿" + lines.map(row =>
    row.map(v => { const s = String(v ?? ""); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(";")
  ).join("\r\n");
  download(`${fileNameBase()}_очередность.csv`, csv, "text/csv");
}

function exportIcs() {
  // В календарь выгружаются только планируемые платежи
  const платежи = SCHEDULE ? SCHEDULE["очередьПлатежей"] : [];
  if (!платежи.length) { syncStatus("Нет платежей для выгрузки в календарь", true); return; }
  download("оплаты_paycalendar.ics", buildIcs(платежи), "text/calendar");
  syncStatus("Файл .ics сохранён. Импорт в Google: настройки календаря → «Импорт и экспорт» → выбрать файл.", false);
}

function download(name, content, mime) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: mime + ";charset=utf-8" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function fileNameBase() {
  return "платежный_календарь_" + (DATA["настройки"]["период"] || "данные");
}

async function importFile(ev) {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const text = await file.text();
    let raw = null;
    if (!/\.csv$/i.test(file.name)) {
      try { raw = JSON.parse(text); } catch (e) { raw = null; }
    }
    let message = "";
    if (raw && raw["кредиты"]) {
      // Схема 1 (полная замена)
      if (!confirm("JSON-схема приложения: заменить ВСЕ данные содержимым файла? (Отмена — только закрыть)")) return;
      DATA = normalizeData(raw);
      message = "Импорт JSON выполнен ✓";
    } else if (raw && raw["банки"]) {
      // Формат Лист3 (полная замена, конвертация)
      if (!confirm("Формат «Лист3»: заменить ВСЕ данные данными из файла?")) return;
      DATA = normalizeData(convertSheet3(raw));
      message = "Импорт Лист3 выполнен ✓";
    } else {
      // CSV — пакетный ввод: добавить к текущим или заменить
      const csv = parseCsvPayments(text);
      let msg = "Найдено записей: " + csv["кредиты"].length;
      if (csv["ошибки"].length) msg += " | Пропущено: " + csv["ошибки"].length;
      if (csv["незнакомые_колонки"].length) msg += " | Незнакомые колонки: " + csv["незнакомые_колонки"].join(", ");
      const replace = confirm(msg + "\n\nOK — заменить все данные, Отмена — добавить к текущим.");
      if (replace) {
        DATA = normalizeData({ ...DATA, "кредиты": csv["кредиты"] });
        DATA["настройки"]["период"] = DATA["настройки"]["период"] || guessPeriod(DATA);
      } else {
        DATA = normalizeData({ ...DATA, "кредиты": DATA["кредиты"].concat(csv["кредиты"]) });
      }
      message = "Импорт CSV: " + csv["кредиты"].length + " записей"
        + (csv["ошибки"].length ? " (пропущено " + csv["ошибки"].length + ")" : "");
      if (csv["ошибки"].length) console.info("Пропущенные строки CSV:", csv["ошибки"]);
      if (csv["незнакомые_колонки"].length) console.info("Незнакомые колонки CSV:", csv["незнакомые_колонки"]);
    }
    saveLocal(DATA);
    renderAll();
    syncStatus(message, false);
  } catch (e) {
    syncStatus("Ошибка импорта: " + e.message, true);
  }
}
