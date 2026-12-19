const FIREBASE_PROJECT_ID = 'countmoney-f82b8';
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const DEFAULT_LEDGER_ID = 'main';
const DUES_ID = 'club-dues';
const DENOMINATIONS = [2000, 1000, 500, 200, 100, 50, 10, 5, 1];

function createEmptyCounts() {
  const c = {};
  for (const v of DENOMINATIONS) c[String(v)] = 0;
  return c;
}

function getDefaultState() {
  return {
    activeAccountId: 'sub-anniversary',
    lastSubFundId: 'sub-anniversary',
    show2000: true,
    isLocked: false,
    subFunds: [
      { id: 'sub-anniversary', name: '校慶周邊款項', counts: createEmptyCounts() },
      { id: 'sub-general', name: '一般總務公費', counts: createEmptyCounts() }
    ],
    clubDues: { id: DUES_ID, name: '總會費', counts: createEmptyCounts() },
    quickLinks: [
      { id: 'link-inventory', title: '庫存管理', url: 'https://dhang0317.github.io/inventory' }
    ],
    logs: [],
    updatedAt: Date.now()
  };
}

// ==================== Firestore REST Value Converters ====================
function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return val.stringValue;
  if ('arrayValue' in val) {
    return (val.arrayValue.values || []).map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const out = {};
    const fields = val.mapValue.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function normalizeCounts(raw) {
  const counts = createEmptyCounts();
  if (raw && typeof raw === 'object') {
    for (const v of DENOMINATIONS) {
      const n = Number(raw[String(v)] ?? raw[v] ?? 0);
      counts[String(v)] = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    }
  }
  return counts;
}

function normalizeState(raw) {
  const def = getDefaultState();
  if (!raw || typeof raw !== 'object') return def;
  const subFunds = Array.isArray(raw.subFunds) && raw.subFunds.length > 0
    ? raw.subFunds.map(sf => ({
        id: String(sf.id || `sub-${Date.now()}`),
        name: String(sf.name || '未命名細項'),
        counts: normalizeCounts(sf.counts)
      }))
    : def.subFunds;
  const clubDues = raw.clubDues && typeof raw.clubDues === 'object'
    ? { id: DUES_ID, name: String(raw.clubDues.name || '總會費'), counts: normalizeCounts(raw.clubDues.counts) }
    : def.clubDues;
  return {
    activeAccountId: raw.activeAccountId || subFunds[0].id,
    lastSubFundId: raw.lastSubFundId || subFunds[0].id,
    show2000: true,
    isLocked: Boolean(raw.isLocked),
    subFunds,
    clubDues,
    quickLinks: Array.isArray(raw.quickLinks) ? raw.quickLinks : def.quickLinks,
    logs: Array.isArray(raw.logs) ? raw.logs : [],
    updatedAt: Number(raw.updatedAt || Date.now())
  };
}

async function fetchLedger(ledgerId = DEFAULT_LEDGER_ID) {
  const url = `${FIRESTORE_BASE}/ledgers/${encodeURIComponent(ledgerId)}`;
  const res = await fetch(url, { method: 'GET', cache: 'no-store' });
  if (res.status === 404) return getDefaultState();
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore 讀取失敗 (${res.status}): ${errText}`);
  }
  const doc = await res.json();
  const raw = fromFirestoreValue({ mapValue: { fields: doc.fields || {} } });
  return normalizeState(raw);
}

async function saveLedger(state, ledgerId = DEFAULT_LEDGER_ID) {
  state.updatedAt = Date.now();
  const url = `${FIRESTORE_BASE}/ledgers/${encodeURIComponent(ledgerId)}`;
  const body = { fields: toFirestoreValue(state).mapValue.fields };
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store'
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Firestore 寫入失敗 (${res.status}): ${errText}`);
  }
  return state;
}

// ==================== Ledger Calculation Helpers ====================
function calcAccountTotals(acc) {
  let bills = 0;
  let coins = 0;
  for (const v of DENOMINATIONS) {
    const qty = Number(acc.counts[String(v)] || 0);
    if (v >= 100) bills += qty * v;
    else coins += qty * v;
  }
  return { bills, coins, total: bills + coins };
}

function calcSubFundsTotals(state) {
  let bills = 0;
  let coins = 0;
  for (const sf of state.subFunds) {
    const t = calcAccountTotals(sf);
    bills += t.bills;
    coins += t.coins;
  }
  return { bills, coins, total: bills + coins };
}

function formatNum(n) {
  return Number(n || 0).toLocaleString('zh-TW');
}

function findAccount(state, accountIdOrName) {
  const key = String(accountIdOrName || '').trim();
  if (!key) return null;
  if (key === DUES_ID || key === state.clubDues.name || key === '總會費') {
    return state.clubDues;
  }
  return state.subFunds.find(sf => sf.id === key || sf.name === key) || null;
}

function makeTimeStr() {
  // Taiwan UTC+8
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = String(now.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function assertUnlocked(state) {
  if (state.isLocked) {
    throw new Error('帳本目前為「已鎖定」狀態，已攔截寫入操作。請先呼叫 set_lock(locked: false) 解鎖。');
  }
}

// ==================== MCP Tool Definitions ====================
const TOOLS = [
  {
    name: 'get_summary',
    description: '讀取總務新台幣帳本總覽，包含細項總計、總會費（獨立計算）、各帳戶餘額與面額明細、鎖定狀態及最近異動紀錄。',
    inputSchema: {
      type: 'object',
      properties: {
        recent_logs: { type: 'integer', description: '回傳最近幾筆異動紀錄（預設 5，最多 50）', default: 5 },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      }
    }
  },
  {
    name: 'get_input_format',
    description: '取得點鈔帳本的輸入格式、支援面額清單（2000~1）與目前所有帳戶（細項分區與總會費）的 ID 與名稱。',
    inputSchema: {
      type: 'object',
      properties: {
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      }
    }
  },
  {
    name: 'set_lock',
    description: '開啟或關閉帳本防誤觸鎖定狀態。鎖定時會阻擋所有新增、更名、刪除與增減張數操作。',
    inputSchema: {
      type: 'object',
      properties: {
        locked: { type: 'boolean', description: 'true 為鎖定，false 為解鎖' },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      },
      required: ['locked']
    }
  },
  {
    name: 'add_subfund',
    description: '新增一個細項分區帳戶（受鎖定狀態保護）。可選擇性指定初始各面額張數/枚數。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '新細項分區名稱' },
        counts: {
          type: 'object',
          description: '選填：初始面額數量對照表，例如 {"1000": 1, "100": 5}',
          additionalProperties: { type: 'integer' }
        },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      },
      required: ['name']
    }
  },
  {
    name: 'rename_subfund',
    description: '更改指定細項分區的名稱（受鎖定狀態保護）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '目標細項分區的 ID 或目前名稱' },
        new_name: { type: 'string', description: '新的細項分區名稱' },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      },
      required: ['account', 'new_name']
    }
  },
  {
    name: 'adjust_count',
    description: '增減或直接設定指定帳戶（細項或總會費）某面額的張數／枚數，並自動寫入異動紀錄（受鎖定狀態保護）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '帳戶 ID 或名稱（例如 sub-anniversary、校慶周邊款項、club-dues、總會費）' },
        denomination: { type: 'integer', description: '面額（2000, 1000, 500, 200, 100, 50, 10, 5, 1）' },
        delta: { type: 'integer', description: '增減數量（正數放入、負數取出）；與 set_count 二擇一' },
        set_count: { type: 'integer', description: '直接設定為指定張數/枚數（>=0）；與 delta 二擇一' },
        note: { type: 'string', description: '選填備註（將附加於異動紀錄中）' },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      },
      required: ['account', 'denomination']
    }
  },
  {
    name: 'delete_log',
    description: '刪除指定編號（log_id 或 0-based index）的異動紀錄（受鎖定狀態保護）。',
    inputSchema: {
      type: 'object',
      properties: {
        log_id: { type: 'string', description: '異動紀錄 ID（若該筆紀錄有 id）' },
        index: { type: 'integer', description: '異動紀錄索引（0 為最新一筆）；若未提供 log_id 則使用 index' },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      }
    }
  },
  {
    name: 'delete_subfund',
    description: '刪除指定的細項分區帳戶，並同步清除該帳戶的所有關聯異動紀錄（受鎖定狀態保護；不可刪除總會費或最後一個細項）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: '要刪除的細項分區 ID 或名稱' },
        ledger_id: { type: 'string', description: '帳本文件 ID（預設 main）', default: 'main' }
      },
      required: ['account']
    }
  }
];

// ==================== Tool Execution ====================
async function executeTool(name, args = {}) {
  const ledgerId = String(args.ledger_id || DEFAULT_LEDGER_ID).trim() || DEFAULT_LEDGER_ID;

  if (name === 'get_summary') {
    const state = await fetchLedger(ledgerId);
    const subTotals = calcSubFundsTotals(state);
    const duesTotals = calcAccountTotals(state.clubDues);
    const limit = Math.max(0, Math.min(50, Number(args.recent_logs ?? 5)));

    const subFundsDetail = state.subFunds.map(sf => ({
      id: sf.id,
      name: sf.name,
      ...calcAccountTotals(sf),
      counts: sf.counts
    }));

    return {
      ledger_id: ledgerId,
      isLocked: state.isLocked,
      subFundsTotal: subTotals,
      clubDues: {
        id: state.clubDues.id,
        name: state.clubDues.name,
        ...duesTotals,
        counts: state.clubDues.counts
      },
      subFunds: subFundsDetail,
      recentLogs: state.logs.slice(0, limit).map((l, idx) => ({ index: idx, ...l })),
      totalLogsCount: state.logs.length,
      summaryText: `細項總計 NT$ ${formatNum(subTotals.total)}（紙鈔 $${formatNum(subTotals.bills)} / 硬幣 $${formatNum(subTotals.coins)}）｜總會費（獨立）NT$ ${formatNum(duesTotals.total)}｜鎖定狀態：${state.isLocked ? '已鎖定' : '未鎖定'}`
    };
  }

  if (name === 'get_input_format') {
    const state = await fetchLedger(ledgerId);
    return {
      ledger_id: ledgerId,
      supportedDenominations: DENOMINATIONS,
      isLocked: state.isLocked,
      accounts: [
        ...state.subFunds.map(sf => ({
          id: sf.id,
          name: sf.name,
          type: 'subfund',
          total: calcAccountTotals(sf).total
        })),
        {
          id: state.clubDues.id,
          name: state.clubDues.name,
          type: 'club_dues',
          total: calcAccountTotals(state.clubDues).total
        }
      ],
      usageHints: {
        adjust_count: '傳入 account（ID 或名稱）、denomination（2000/1000/500/200/100/50/10/5/1）與 delta（或 set_count）',
        lock_protection: '當 isLocked 為 true 時，所有寫入工具都會被阻擋，需先呼叫 set_lock(locked: false)'
      }
    };
  }

  if (name === 'set_lock') {
    if (typeof args.locked !== 'boolean') {
      throw new Error('參數 locked 必須為布林值 (true / false)');
    }
    const state = await fetchLedger(ledgerId);
    state.isLocked = args.locked;
    await saveLedger(state, ledgerId);
    return {
      ok: true,
      isLocked: state.isLocked,
      message: state.isLocked ? '帳本已鎖定（已凍結新增、修改與刪除）' : '帳本已解鎖（允許編輯）'
    };
  }

  if (name === 'add_subfund') {
    const state = await fetchLedger(ledgerId);
    assertUnlocked(state);
    const subName = String(args.name || '').trim();
    if (!subName) throw new Error('請提供細項分區名稱 (name)');
    if (state.subFunds.some(sf => sf.name === subName)) {
      throw new Error(`已存在同名細項分區：「${subName}」`);
    }
    const id = `sub_${Date.now()}`;
    const counts = normalizeCounts(args.counts);
    const newSf = { id, name: subName, counts };
    state.subFunds.push(newSf);
    const totals = calcAccountTotals(newSf);
    await saveLedger(state, ledgerId);
    return {
      ok: true,
      account: { id, name: subName, ...totals, counts },
      message: `已新增細項分區「${subName}」（ID: ${id}，初始餘額 NT$ ${formatNum(totals.total)}）`
    };
  }

  if (name === 'rename_subfund') {
    const state = await fetchLedger(ledgerId);
    assertUnlocked(state);
    const target = state.subFunds.find(sf => sf.id === args.account || sf.name === args.account);
    if (!target) throw new Error(`找不到細項分區：「${args.account}」`);
    const newName = String(args.new_name || '').trim();
    if (!newName) throw new Error('請提供新名稱 (new_name)');
    const oldName = target.name;
    target.name = newName;
    state.logs.forEach(l => {
      if (l.accountId === target.id) l.accountName = newName;
    });
    await saveLedger(state, ledgerId);
    return {
      ok: true,
      id: target.id,
      oldName,
      newName,
      message: `已將「${oldName}」更名為「${newName}」`
    };
  }

  if (name === 'adjust_count') {
    const state = await fetchLedger(ledgerId);
    assertUnlocked(state);
    const acc = findAccount(state, args.account);
    if (!acc) throw new Error(`找不到帳戶：「${args.account}」`);
    const denom = Number(args.denomination);
    if (!DENOMINATIONS.includes(denom)) {
      throw new Error(`不支援的面額：${args.denomination}（支援：${DENOMINATIONS.join(', ')}）`);
    }
    const current = Number(acc.counts[String(denom)] || 0);
    let next;
    if (args.set_count !== undefined && args.set_count !== null) {
      next = Math.max(0, Math.floor(Number(args.set_count)));
    } else if (args.delta !== undefined && args.delta !== null) {
      next = Math.max(0, current + Math.trunc(Number(args.delta)));
    } else {
      throw new Error('請提供 delta 或 set_count 參數');
    }
    const actualDelta = next - current;
    acc.counts[String(denom)] = next;
    const unit = denom >= 100 ? '張' : '枚';
    const noteSuffix = args.note ? `（${String(args.note).trim()}）` : '';
    const desc = actualDelta >= 0
      ? `放入 $${denom} × ${actualDelta}${unit}${noteSuffix}`
      : `取出 $${denom} × ${Math.abs(actualDelta)}${unit}${noteSuffix}`;
    const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const logEntry = {
      id: logId,
      time: makeTimeStr(),
      accountId: acc.id,
      accountName: acc.name,
      desc,
      diff: actualDelta * denom
    };
    state.logs.unshift(logEntry);
    if (state.logs.length > 100) state.logs.pop();
    await saveLedger(state, ledgerId);
    const totals = calcAccountTotals(acc);
    return {
      ok: true,
      account: { id: acc.id, name: acc.name, ...totals },
      denomination: denom,
      previousCount: current,
      newCount: next,
      actualDelta,
      log: logEntry,
      message: `${acc.name}：${desc}，目前 $${denom} 為 ${next}${unit}，帳戶餘額 NT$ ${formatNum(totals.total)}`
    };
  }

  if (name === 'delete_log') {
    const state = await fetchLedger(ledgerId);
    assertUnlocked(state);
    let removeIdx = -1;
    if (args.log_id) {
      removeIdx = state.logs.findIndex(l => l.id === args.log_id);
    } else if (args.index !== undefined && args.index !== null) {
      const idx = Math.trunc(Number(args.index));
      if (idx >= 0 && idx < state.logs.length) removeIdx = idx;
    } else {
      throw new Error('請提供 log_id 或 index');
    }
    if (removeIdx === -1) {
      throw new Error(`找不到指定的異動紀錄（log_id=${args.log_id ?? ''}, index=${args.index ?? ''}）`);
    }
    const [removed] = state.logs.splice(removeIdx, 1);
    await saveLedger(state, ledgerId);
    return {
      ok: true,
      removed,
      remainingLogsCount: state.logs.length,
      message: `已刪除異動紀錄：${removed.accountName} - ${removed.desc}`
    };
  }

  if (name === 'delete_subfund') {
    const state = await fetchLedger(ledgerId);
    assertUnlocked(state);
    if (args.account === DUES_ID || args.account === state.clubDues.name) {
      throw new Error('不可刪除「總會費」專區');
    }
    const idx = state.subFunds.findIndex(sf => sf.id === args.account || sf.name === args.account);
    if (idx === -1) throw new Error(`找不到細項分區：「${args.account}」`);
    if (state.subFunds.length <= 1) {
      throw new Error('至少需保留 1 個細項分區，無法刪除');
    }
    const [removed] = state.subFunds.splice(idx, 1);
    const beforeLogs = state.logs.length;
    state.logs = state.logs.filter(l => l.accountId !== removed.id);
    const clearedLogs = beforeLogs - state.logs.length;
    if (state.activeAccountId === removed.id) {
      state.activeAccountId = state.subFunds[0].id;
    }
    if (state.lastSubFundId === removed.id) {
      state.lastSubFundId = state.subFunds[0].id;
    }
    await saveLedger(state, ledgerId);
    return {
      ok: true,
      deletedAccount: { id: removed.id, name: removed.name },
      clearedLogsCount: clearedLogs,
      message: `已刪除細項分區「${removed.name}」${clearedLogs > 0 ? `，並一併清除 ${clearedLogs} 筆關聯異動紀錄` : '（無殘留關聯紀錄）'}`
    };
  }

  throw new Error(`未知的工具名稱：${name}`);
}

// ==================== Vercel HTTP Handler (MCP JSON-RPC 2.0) ====================
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method === 'GET') {
    return res.status(200).json({
      name: 'countmoney-mcp',
      version: '1.0.0',
      protocol: 'MCP Streamable HTTP (JSON-RPC 2.0)',
      tools: TOOLS.map(t => t.name)
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const rpc = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const { id, method, params } = rpc;

  // Notifications have no id and expect 202/204 with empty body
  if (id === undefined && typeof method === 'string' && method.startsWith('notifications/')) {
    return res.status(202).end();
  }

  const ok = (result) => res.status(200).json({ jsonrpc: '2.0', id: id ?? null, result });
  const fail = (code, message) => res.status(200).json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  try {
    if (method === 'initialize') {
      return ok({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'countmoney-mcp', version: '1.0.0' }
      });
    }

    if (method === 'ping') {
      return ok({});
    }

    if (method === 'tools/list') {
      return ok({ tools: TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const data = await executeTool(toolName, toolArgs);
        return ok({
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: false
        });
      } catch (toolErr) {
        return ok({
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: toolErr.message }, null, 2) }],
          isError: true
        });
      }
    }

    return fail(-32601, `Method not found: ${method}`);
  } catch (err) {
    return fail(-32603, err.message || 'Internal server error');
  }
}
