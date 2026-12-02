const byId = id => document.getElementById(id);
const service = byId('service');
const preset = byId('preset');
const start = byId('start');
const end = byId('end');
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
const integer = new Intl.NumberFormat('en-US');
const dates = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const dayMs = 86400000;

const formatDay = day => dates.format(new Date(day));
const shift = (day, count) => new Date(Date.parse(day) + count * dayMs).toISOString().slice(0, 10);
const number = value => value == null ? '—' : integer.format(value);
const percent = value => value == null ? '—' : (100 * value).toFixed(2) + '%';
const latency = value => value == null ? '—' : number(value) + ' ms';
const usd = value => value == null ? '—' : money.format(value);

const columns = [
  ['service', 'Service', value => value],
  ['requests', 'Requests', number],
  ['errors', 'Errors', number],
  ['error_rate', 'Error rate', percent],
  ['p95_ms', 'Daily p95', latency],
  ['cost_usd', 'Spend', usd],
];
const trendMetrics = [columns[1], columns[3], columns[4], columns[5]];

let available;
let view;
let requestId = 0;
let sortKey = 'error_rate';
let descending = true;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function selectRange() {
  byId('custom').hidden = preset.value !== 'custom';
  if (preset.value === 'latest') {
    start.value = end.value = available.end;
  }
  if (preset.value === 'week') {
    end.value = available.end;
    start.value = [available.start, shift(end.value, -6)].sort().at(-1);
  }
  if (preset.value === 'full') {
    start.value = available.start;
    end.value = available.end;
  }
}

async function refresh() {
  const id = ++requestId;
  const error = byId('error');
  error.hidden = true;
  if (available && (!start.validity.valid || !end.validity.valid || start.value > end.value)) {
    error.textContent = 'Choose a valid start and end date within the available data.';
    error.hidden = false;
    byId('dashboard').hidden = true;
    return;
  }
  const params = new URLSearchParams();
  if (available) {
    params.set('start', start.value);
    params.set('end', end.value);
    if (service.value) params.set('service', service.value);
  }
  byId('dashboard').setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/dashboard?' + params);
    if (!response.ok) throw new Error('Usage data could not be loaded (' + response.status + ').');
    const data = await response.json();
    if (id !== requestId) return;
    if (!available) {
      available = data.available;
      for (const name of available.services) service.append(new Option(name, name));
      for (const input of [start, end]) {
        input.min = available.start;
        input.max = available.end;
      }
      selectRange();
      service.disabled = false;
      preset.disabled = false;
      byId('dataset').textContent = available.start + ' to ' + available.end +
        ' · ' + available.services.length + ' services';
    }
    view = data;
    render();
    byId('dashboard').hidden = false;
  } catch (failure) {
    if (id !== requestId) return;
    error.textContent = failure.message;
    error.hidden = false;
    byId('dashboard').hidden = true;
    if (!available) byId('dataset').textContent = 'Usage data unavailable';
  } finally {
    if (id === requestId) byId('dashboard').setAttribute('aria-busy', 'false');
  }
}

function render() {
  const {range, summary, records, series, flags, alerts} = view;
  const endLabel = formatDay(range.end);
  const dateLabel = range.start === range.end
    ? endLabel
    : formatDay(range.start) + ' – ' + endLabel;

  byId('window').textContent = dateLabel;
  byId('attention').classList.toggle('clear', !alerts.length);
  byId('attention-context').textContent = alerts.length
    ? endLabel + ' compared with each service’s prior 7-day median.'
    : 'No measured threshold breaches on ' + endLabel + ' with sufficient history.';
  byId('alerts').replaceChildren(...alerts.map(alert => {
    const details = alert.signals.map(signal => {
      const format = signal.metric === 'error_rate' ? percent : latency;
      const label = signal.metric === 'error_rate' ? 'error rate' : 'p95';
      return label + ' ' + format(signal.value) + ' vs ' + format(signal.baseline);
    });
    const item = element('li');
    item.append(element('strong', alert.service), ' · ' + details.join(' · '));
    return item;
  }));

  const metrics = [
    ['Requests', number(summary.requests), 'Selected range'],
    ['Error rate', percent(summary.error_rate), number(summary.errors) + ' errors'],
    ['Recorded spend', usd(summary.cost_usd), summary.cost_records + ' valid cost records'],
    ['Reporting coverage', summary.reported + ' / ' + summary.expected, 'Service-days received'],
  ];
  byId('summary').replaceChildren(...metrics.map(([label, value, detail]) => {
    const card = element('article', null, 'metric');
    card.append(
      element('p', label),
      element('strong', value),
      element('p', detail, 'muted'),
    );
    return card;
  }));

  renderTable();
  byId('trend-context').textContent = service.value
    ? service.value + ' · ' + dateLabel
    : 'All services · ' + dateLabel;
  const rowsByDay = new Map();
  for (const row of records) {
    if (!rowsByDay.has(row.date)) rowsByDay.set(row.date, []);
    rowsByDay.get(row.date).push(row);
  }
  const days = [];
  for (let day = range.start; day <= range.end; day = shift(day, 1)) {
    days.push(day);
  }
  renderTrends(days, rowsByDay, series);

  byId('flag-summary').textContent =
    flags.length + ' in this selection · ' + view.flag_count + ' in the full dataset';
  byId('show-flags').hidden = flags.length === view.flag_count;
  byId('flag-list').replaceChildren(...flags.map(flag =>
    element('li', formatDay(flag.date) + ' · ' + flag.service + ' · ' + flag.message)));
}

function total(rows, key) {
  const values = rows.map(row => row[key]).filter(value => value != null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

function renderTable() {
  const rows = view.series.map(({service: name, region}) => {
    const records = view.records.filter(row => row.service === name && row.region === region);
    const requests = total(records, 'requests');
    const errors = total(records, 'errors');
    const last = records.find(row => row.date === view.range.end);
    return {
      service: name,
      region,
      requests,
      errors,
      error_rate: requests ? errors / requests : null,
      p95_ms: last?.p95_ms ?? null,
      cost_usd: total(records, 'cost_usd'),
    };
  });
  rows.sort((a, b) => {
    const x = a[sortKey];
    const y = b[sortKey];
    if (x == null) return y == null ? a.service.localeCompare(b.service) : 1;
    if (y == null) return -1;
    const result = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return (descending ? -result : result) || a.service.localeCompare(b.service);
  });
  columns.forEach(([key, label], index) => {
    const heading = byId('columns').children[index];
    heading.firstChild.textContent = label + (sortKey === key ? (descending ? ' ▾' : ' ▴') : '');
    if (sortKey === key) heading.setAttribute('aria-sort', descending ? 'descending' : 'ascending');
    else heading.removeAttribute('aria-sort');
  });
  byId('services').replaceChildren(...rows.map(row => {
    const tr = element('tr');
    for (const [key, , format] of columns) {
      const td = element('td');
      if (key === 'service') {
        const button = element('button', row.service, 'link');
        button.type = 'button';
        button.title = 'Filter to ' + row.service;
        button.onclick = () => {
          service.value = row.service;
          service.focus();
          refresh();
        };
        td.append(button, element('div', row.region, 'muted note'));
      } else {
        td.textContent = format(row[key]);
      }
      tr.append(td);
    }
    return tr;
  }));
}

function renderTrends(days, rowsByDay, series) {
  const palette = ['#08747e', '#75459e', '#b65715', '#2b683c', '#b52e64', '#1a58a1', '#826407', '#5b625c'];
  const charts = trendMetrics.map(([key, label, format]) => {
    const chart = element('article', null, 'chart');
    chart.append(element('h3', label));
    // Percentiles stay per service and region. Other metrics show daily totals or weighted error rate.
    const lines = key === 'p95_ms'
      ? series.map(pair => days.map(day => rowsByDay.get(day)?.find(row =>
          row.service === pair.service && row.region === pair.region)?.p95_ms ?? null))
      : [days.map(day => {
          const rows = rowsByDay.get(day) ?? [];
          if (key !== 'error_rate') return total(rows, key);
          const requests = total(rows, 'requests');
          return requests ? total(rows, 'errors') / requests : null;
        })];
    const values = lines.flat().filter(value => value != null);
    if (!values.length) {
      chart.append(element('p', 'No measured values', 'muted'));
      return chart;
    }
    const canvas = element('canvas');
    canvas.width = 480;
    canvas.height = 224;
    canvas.setAttribute('role', 'img');
    const description = label + ' from ' + formatDay(days[0]) + ' to ' + formatDay(days.at(-1)) +
      ', measured values ' + format(Math.min(...values)) + ' to ' + format(Math.max(...values));
    canvas.setAttribute('aria-label', description);
    canvas.title = description;
    drawLines(canvas, lines, Math.max(...values) || 1, palette);
    chart.append(canvas, element('p', '0 to ' + format(Math.max(...values)), 'muted'));
    if (key === 'p95_ms' && lines.length > 1) {
      const legend = element('p');
      series.forEach(({service: name, region}, i) => {
        const item = element('span', '● ' + name + (service.value ? ' ' + region : ''));
        item.style.color = palette[i % palette.length];
        item.style.marginRight = '.5rem';
        legend.append(item, ' ');
      });
      chart.append(legend);
    }
    return chart;
  });
  byId('trends').replaceChildren(...charts);
}

function drawLines(canvas, lines, max, palette) {
  const ctx = canvas.getContext('2d');
  const width = canvas.width;
  const height = canvas.height;
  ctx.strokeStyle = '#cfdae5';
  for (const y of [12, height / 2, height - 12]) {
    ctx.beginPath();
    ctx.moveTo(10, y);
    ctx.lineTo(width - 10, y);
    ctx.stroke();
  }
  lines.forEach((line, i) => {
    ctx.strokeStyle = ctx.fillStyle = palette[i % palette.length];
    ctx.lineWidth = 3;
    let previous = null;
    line.forEach((value, index) => {
      if (value == null) {
        previous = null;
        return;
      }
      const x = line.length === 1 ? width / 2 : 10 + index * (width - 20) / (line.length - 1);
      const y = height - 12 - value * (height - 24) / max;
      ctx.beginPath();
      if (previous) {
        ctx.moveTo(...previous);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      if (!previous || line[index + 1] == null) {
        ctx.beginPath();
        ctx.arc(x, y, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      previous = [x, y];
    });
  });
}

for (const [key, label] of columns) {
  const heading = element('th');
  heading.scope = 'col';
  const button = element('button', label);
  button.type = 'button';
  button.onclick = () => {
    descending = sortKey === key ? !descending : key !== 'service';
    sortKey = key;
    renderTable();
  };
  heading.append(button);
  byId('columns').append(heading);
}
byId('filters').addEventListener('submit', event => event.preventDefault());
service.addEventListener('change', refresh);
preset.addEventListener('change', () => {
  selectRange();
  refresh();
});
start.addEventListener('change', refresh);
end.addEventListener('change', refresh);
byId('show-flags').onclick = () => {
  service.value = '';
  preset.value = 'full';
  selectRange();
  refresh();
};
refresh();
