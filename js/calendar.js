"use strict";

// ============================================================
// Рендер: месяц-сетка календаря и вспомогательные элементы
// ============================================================

const MONTH_NAMES = [
  "январь", "февраль", "март", "апрель", "май", "июнь",
  "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"
];

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

// Рисует месячную сетку. payments — результат computeSchedule (только текущий месяц).
function renderCalendarGrid(el, месяц, платежиМесяца, начальныйОстаток, доходы) {
  el.innerHTML = "";

  const [y, m] = месяц.split("-").map(Number);
  const daysInMonth = new Date(y, m, 0).getDate();
  const firstDow = (new Date(y, m - 1, 1).getDay() + 6) % 7; // 0 = Пн

  // Платежи и доходы по дням
  const byDay = {};
  платежиМесяца.forEach(p => {
    const d = Number(p.дата.slice(8, 10));
    (byDay[d] = byDay[d] || []).push(p);
  });
  const incomeByDay = {};
  доходы.forEach(x => {
    if (x["дата"] && x["дата"].startsWith(месяц)) {
      const d = Number(x["дата"].slice(8, 10));
      (incomeByDay[d] = incomeByDay[d] || []).push(x);
    }
  });

  // Остаток показываем после последнего платежа дня (из общего прогона computeSchedule)
  const остатокКДню = {};
  платежиМесяца.forEach(p => (остатокКДню[p.дата.slice(8, 10)] = p["остаток_после"]));

  const head = document.createElement("div");
  head.className = "cal-head";
  WEEKDAYS.forEach(w => {
    const s = document.createElement("div");
    s.textContent = w;
    head.appendChild(s);
  });
  el.appendChild(head);

  const grid = document.createElement("div");
  grid.className = "cal-grid";
  for (let i = 0; i < firstDow; i++) grid.appendChild(document.createElement("div"));

  const todayIso = new Date().toISOString().slice(0, 10);
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${месяц}-${String(day).padStart(2, "0")}`;
    const cell = document.createElement("div");
    cell.className = "cal-cell";

    if (iso === todayIso) cell.classList.add("today");

    const num = document.createElement("div");
    num.className = "cal-day";
    num.textContent = day;
    cell.appendChild(num);

    (incomeByDay[day] || []).forEach(x => {
      const tag = document.createElement("div");
      tag.className = "cal-income";
      tag.textContent = `+ ${x["название"]} ${fmtMoney(x["сумма"])}`;
      cell.appendChild(tag);
    });

    (byDay[day] || []).forEach(p => {
      const tag = document.createElement("div");
      tag.className = "cal-payment"
        + (p.дефицит ? " deficit" : "")
        + (p.уплачен ? " paid" : "");
      tag.title = p.уплачен
        ? `${p.банк}: ${fmtMoney(p.сумма)} — уплачено`
        : `${p.банк}: ${fmtMoney(p.сумма)}${p.дефицит ? ` — дефицит ${fmtMoney(p["не_хватает"])}` : ""}`;
      tag.textContent = (p.уплачен ? "✓ " : "") + `${p.банк} ${fmtMoney(p.сумма)}`;
      cell.appendChild(tag);
    });

    if (byDay[day] && остатокКДню[day] !== undefined) {
      const rem = document.createElement("div");
      rem.className = "cal-remainder" + (остатокКДню[day] < 0 ? " deficit" : "");
      rem.textContent = `Остаток: ${fmtMoney(остатокКДню[day])}`;
      cell.appendChild(rem);
    }

    grid.appendChild(cell);
  }
  el.appendChild(grid);
}

// Список платежей месяца, сгруппированный по датам (очерёдность)
function renderQueueList(el, платежиМесяца) {
  el.innerHTML = "";
  if (!платежиМесяца.length) {
    el.innerHTML = "<p class='muted'>Платежей в этом месяце нет.</p>";
    return;
  }
  const ol = document.createElement("ol");
  ol.className = "queue-list";
  платежиМесяца.forEach((p, i) => {
    const li = document.createElement("li");
    li.className = p.дефицит ? "deficit" : "";
    li.innerHTML =
      `<div class="q-top"><span class="q-bank">${esc(p.банк)}</span>` +
      `<span class="q-sum">${fmtMoney(p.сумма)}</span></div>` +
      `<div class="q-sub">${fmtDate(p.дата)} · после платежа: ${fmtMoney(p["остаток_после"])}` +
      (p.дефицит ? ` ⛔ не хватает ${fmtMoney(p["не_хватает"])}` : "") + "</div>" +
      (p.комментарий ? `<div class="q-sub muted">${esc(p.комментарий)}</div>` : "");
    ol.appendChild(li);
  });
  el.appendChild(ol);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[c]);
}
