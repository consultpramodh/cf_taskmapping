/**
 * Striven Item Group Builder (standalone utility, NOT part of Task Mapping).
 *
 * Purpose: read a Sales Order, find the item combinations on it, and propose
 * one new Item Group per combination, named after the combination's
 * Description line.
 *
 * Run it in its OWN Apps Script project so the live Task Mapping project and
 * its triggers are never touched. Setup:
 *   1. script.google.com -> New project -> paste this file.
 *   2. Project Settings -> Script properties:
 *        CLIENT_ID      Striven API client id
 *        CLIENT_SECRET  Striven API client secret
 *   3. Run tmig_previewSalesOrder29267 and approve the permissions.
 *
 * Step 1 (read only):  tmig_previewSalesOrder29267()
 *   Writes two tabs to the "Striven Item Group Builder" spreadsheet:
 *     "SO <n> Lines"            every line, with the combination it was put in
 *     "SO <n> Proposed Groups"  one row per proposed Item Group + components
 *   Edit the "Group Name" column on the Lines tab to fix any grouping, then
 *   run tmig_rebuildProposalFromLinesSheet() to refresh the proposal tab.
 *
 * Step 2 (read only):  tmig_inspectItem(<id of an EXISTING item group>)
 *   Logs Striven's JSON for an existing Item Group, so the create payload can
 *   match Striven's real schema. Nothing is created by this file yet.
 *
 * Every call here is a GET (plus the token request). Nothing is written to
 * Striven.
 */

const TMIG = {
  API_BASE: 'https://api.striven.com',
  SPREADSHEET_NAME: 'Striven Item Group Builder',
  SPREADSHEET_PROPERTY: 'TMIG_SPREADSHEET_ID',
  TOKEN_CACHE_KEY: 'TMIG_STRIVEN_TOKEN'
};

/* ------------------------------------------------------------------ */
/* Entry points                                                        */
/* ------------------------------------------------------------------ */

function tmig_previewSalesOrder29267() {
  return tmig_previewFromSalesOrder(29267);
}

/**
 * Read-only. Fetches the Sales Order (by internal ID, the number in the
 * sales-orders/<id> URL), groups its lines into combinations and writes the
 * Lines and Proposed Groups tabs.
 */
function tmig_previewFromSalesOrder(orderId) {
  const id = Number(orderId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error('Pass the Sales Order ID from the Striven URL, e.g. 29267.');
  }

  const order = tmig_get_('/v1/sales-orders/' + id) || {};
  const rawLines = tmig_lineItemsOf_(order);
  if (!rawLines.length) {
    Logger.log('Order keys: ' + Object.keys(order).join(', '));
    throw new Error('Sales Order ' + id + ' returned no line items. ' +
      'Order keys are in the log; send them over so the reader can be adjusted.');
  }

  const lines = tmig_flattenLines_(rawLines);
  if (!lines.some(function(l) { return l.isHeader; })) tmig_assignGroups_(lines);

  const orderNumber = tmig_clean_(tmig_first_(order,
    ['orderNumber', 'OrderNumber', 'number', 'Number'])) || String(id);
  const label = 'SO ' + orderNumber;

  const ss = tmig_spreadsheet_();
  tmig_writeLinesSheet_(ss, label + ' Lines', lines);
  const groups = tmig_buildProposal_(lines);
  tmig_writeProposalSheet_(ss, label + ' Proposed Groups', groups);

  // Sample of the raw shape, for adjusting field names if needed.
  Logger.log('Line item keys: ' + Object.keys(rawLines[0] || {}).join(', '));
  Logger.log('First line raw: ' + JSON.stringify(rawLines[0]).slice(0, 2000));
  Logger.log('Lines: ' + lines.length + ', proposed Item Groups: ' + groups.length);
  Logger.log('Spreadsheet: ' + ss.getUrl());
  return { lines: lines.length, groups: groups.length, url: ss.getUrl() };
}

/**
 * Rebuilds the Proposed Groups tab from the (possibly hand-edited) Lines tab.
 * Pass the Lines tab name; defaults to the most recent "... Lines" tab.
 */
function tmig_rebuildProposalFromLinesSheet(linesSheetName) {
  const ss = tmig_spreadsheet_();
  const sheet = linesSheetName
    ? ss.getSheetByName(linesSheetName)
    : ss.getSheets().filter(function(s) { return /Lines$/.test(s.getName()); })[0];
  if (!sheet) throw new Error('No "... Lines" tab found.');

  const values = sheet.getDataRange().getValues();
  const header = values.shift();
  const col = function(name) {
    const i = header.indexOf(name);
    if (i < 0) throw new Error('Lines tab is missing column: ' + name);
    return i;
  };
  const lines = values.map(function(r) {
    return {
      lineNo: r[col('Line #')],
      itemId: tmig_clean_(r[col('Item ID')]),
      itemName: tmig_clean_(r[col('Item Name')]),
      description: tmig_clean_(r[col('Description')]),
      qty: r[col('Qty')],
      price: r[col('Price')],
      isHeader: String(r[col('Is Header')]).toUpperCase() === 'TRUE',
      groupName: tmig_clean_(r[col('Group Name')])
    };
  });

  const groups = tmig_buildProposal_(lines);
  const name = sheet.getName().replace(/Lines$/, 'Proposed Groups');
  tmig_writeProposalSheet_(ss, name, groups);
  Logger.log('Proposed Item Groups: ' + groups.length + ' -> ' + ss.getUrl());
  return groups.length;
}

/** Run-button wrapper: the existing "Venting Package" Item Group on SO 29267. */
function tmig_inspectItem42686() {
  return tmig_inspectItem(42686);
}

/**
 * Read-only. Logs Striven's JSON for one item. Point it at an existing Item
 * Group so the create step can copy Striven's exact structure.
 */
function tmig_inspectItem(itemId) {
  const id = Number(itemId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Pass an item ID.');
  const item = tmig_get_('/v1/items/' + id);
  Logger.log(JSON.stringify(item, null, 2));
  return item;
}

/* ------------------------------------------------------------------ */
/* Grouping                                                            */
/* ------------------------------------------------------------------ */

function tmig_lineItemsOf_(order) {
  const keys = ['lineItems', 'LineItems', 'items', 'Items', 'orderItems', 'OrderItems'];
  for (let i = 0; i < keys.length; i++) {
    if (Array.isArray(order[keys[i]])) return order[keys[i]];
  }
  return [];
}

/**
 * Striven returns a group line with its components nested in
 * itemGroupLineItems. Each such line is one combination: its Description is
 * the new group name and the nested lines are the components. The line's own
 * item (an existing Item Group) is kept as "Based On" for reference.
 */
function tmig_flattenLines_(rawLines) {
  const out = [];
  rawLines.forEach(function(raw) {
    const header = tmig_normalizeLine_(raw, out.length);
    out.push(header);
    const children = tmig_first_(raw, ['itemGroupLineItems', 'ItemGroupLineItems']);
    if (!Array.isArray(children) || !children.length) return;
    header.isHeader = true;
    header.groupName = tmig_groupNameOf_(header);
    children.forEach(function(childRaw) {
      const child = tmig_normalizeLine_(childRaw, out.length);
      child.parentLineId = header.lineId;
      child.groupName = header.groupName;
      if (!child.description) child.description = child.itemName;
      out.push(child);
    });
  });
  return out;
}

function tmig_normalizeLine_(raw, index) {
  const item = tmig_objOf_(tmig_first_(raw, ['item', 'Item']));
  const type = tmig_first_(raw, ['lineItemType', 'LineItemType', 'type', 'Type', 'itemType', 'ItemType']);
  const typeName = tmig_clean_(typeof type === 'object' && type ? tmig_first_(type, ['name', 'Name']) : type);
  const parent = tmig_first_(raw, ['parentLineItemId', 'ParentLineItemId', 'parentId', 'ParentId',
    'groupLineItemId', 'GroupLineItemId', 'parentLineId', 'ParentLineId']);
  return {
    lineNo: index + 1,
    lineId: tmig_clean_(tmig_first_(raw, ['id', 'Id', 'lineItemId', 'LineItemId'])),
    parentLineId: tmig_clean_(typeof parent === 'object' && parent ? tmig_first_(parent, ['id', 'Id']) : parent),
    itemId: tmig_clean_(tmig_first_(item, ['id', 'Id']) || tmig_first_(raw, ['itemId', 'ItemId'])),
    itemName: tmig_clean_(tmig_first_(item, ['name', 'Name']) || tmig_first_(raw, ['itemName', 'ItemName'])),
    description: tmig_clean_(tmig_first_(raw, ['description', 'Description'])),
    qty: tmig_first_(raw, ['qty', 'Qty', 'quantity', 'Quantity']),
    price: tmig_first_(raw, ['price', 'Price', 'unitPrice', 'UnitPrice']),
    typeName: typeName,
    isHeader: false,
    groupName: ''
  };
}

/**
 * Two ways a combination shows up on an order:
 *  a) lines carry a parent line id -> children belong to that parent, and
 *     the parent's Description is the group name;
 *  b) a description-only line (no item, or a text/comment/header line type)
 *     opens a combination; the item lines after it belong to it until the
 *     next such line.
 * Lines before any header stay ungrouped (blank Group Name) for review.
 */
function tmig_assignGroups_(lines) {
  const byId = {};
  lines.forEach(function(l) { if (l.lineId) byId[l.lineId] = l; });
  const hasParents = lines.some(function(l) { return l.parentLineId && byId[l.parentLineId]; });

  if (hasParents) {
    lines.forEach(function(l) {
      const parent = l.parentLineId && byId[l.parentLineId];
      if (parent) {
        parent.isHeader = true;
        l.groupName = tmig_groupNameOf_(parent);
      }
    });
    lines.forEach(function(l) { if (l.isHeader) l.groupName = tmig_groupNameOf_(l); });
    return;
  }

  let current = '';
  lines.forEach(function(l) {
    const textType = /text|comment|header|description|note|section|group/i.test(l.typeName);
    if (!l.itemId || textType) {
      l.isHeader = true;
      current = tmig_groupNameOf_(l);
      l.groupName = current;
    } else {
      l.groupName = current;
    }
  });
}

function tmig_groupNameOf_(line) {
  // First line of the description; Striven item names should stay short.
  return tmig_clean_((line.description || line.itemName).split(/\r?\n/)[0]);
}

/** One proposal per distinct (name + components); repeats are merged. */
function tmig_buildProposal_(lines) {
  const order = [];
  const groups = {};
  lines.forEach(function(l) {
    if (!l.groupName) return;
    if (!groups[l.groupName]) {
      groups[l.groupName] = { name: l.groupName, components: [], header: null };
      order.push(l.groupName);
    }
    if (l.isHeader) {
      // The header supplies the name; only the lines under it are components.
      if (!groups[l.groupName].header) groups[l.groupName].header = l;
      return;
    }
    if (l.itemId) groups[l.groupName].components.push(l);
  });

  // Merge identical repeats; flag same name with different contents.
  const seen = {};
  const result = [];
  order.forEach(function(name) {
    const g = groups[name];
    const signature = g.components.map(function(c) { return c.itemId + 'x' + c.qty; }).sort().join('|');
    g.signature = signature;
    g.note = '';
    if (!g.components.length) g.note = 'No item lines found under this description.';
    if (seen[signature] && signature) {
      g.note = 'Same items as "' + seen[signature] + '" - check whether both are needed.';
    } else if (signature) {
      seen[signature] = name;
    }
    result.push(g);
  });
  return result;
}

/* ------------------------------------------------------------------ */
/* Sheets                                                              */
/* ------------------------------------------------------------------ */

function tmig_spreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty(TMIG.SPREADSHEET_PROPERTY);
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (err) {}
  }
  const active = SpreadsheetApp.getActiveSpreadsheet && SpreadsheetApp.getActiveSpreadsheet();
  const ss = active || SpreadsheetApp.create(TMIG.SPREADSHEET_NAME);
  props.setProperty(TMIG.SPREADSHEET_PROPERTY, ss.getId());
  return ss;
}

function tmig_resetSheet_(ss, name) {
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  return sheet;
}

function tmig_writeLinesSheet_(ss, name, lines) {
  const sheet = tmig_resetSheet_(ss, name);
  const header = ['Line #', 'Line ID', 'Parent Line ID', 'Item ID', 'Item Name',
    'Description', 'Qty', 'Price', 'Line Type', 'Is Header', 'Group Name'];
  const rows = lines.map(function(l) {
    return [l.lineNo, l.lineId, l.parentLineId, l.itemId, l.itemName,
      l.description, l.qty, l.price, l.typeName, l.isHeader, l.groupName];
  });
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, header.length, Math.max(rows.length + 1, 1), 1).setBackground('#fff8e1');
}

function tmig_writeProposalSheet_(ss, name, groups) {
  const sheet = tmig_resetSheet_(ss, name);
  const header = ['New Item Group Name', 'Based On (existing item)', 'Group Price on SO',
    'Component Item ID', 'Component Item Name', 'Qty', 'Price', 'Source Line #', 'Note'];
  const rows = [];
  groups.forEach(function(g) {
    const h = g.header || {};
    const basedOn = h.itemId ? h.itemId + ' - ' + h.itemName : '';
    if (!g.components.length) {
      rows.push([g.name, basedOn, h.price, '', '', '', '', h.lineNo || '', g.note]);
      return;
    }
    g.components.forEach(function(c, i) {
      const first = i === 0;
      rows.push([first ? g.name : '', first ? basedOn : '', first ? h.price : '',
        c.itemId, c.itemName, c.qty, c.price, c.lineNo, first ? g.note : '']);
    });
  });
  sheet.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
  if (rows.length) sheet.getRange(2, 1, rows.length, header.length).setValues(rows);
  sheet.setFrozenRows(1);
}

/* ------------------------------------------------------------------ */
/* Striven API (read only)                                             */
/* ------------------------------------------------------------------ */

function tmig_token_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(TMIG.TOKEN_CACHE_KEY);
  if (cached) return cached;

  const props = PropertiesService.getScriptProperties();
  const clientId = props.getProperty('CLIENT_ID');
  const clientSecret = props.getProperty('CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('Add CLIENT_ID and CLIENT_SECRET under Project Settings -> Script properties.');
  }

  const response = UrlFetchApp.fetch(TMIG.API_BASE + '/accesstoken', {
    method: 'post',
    payload: {
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
      scope: 'api'
    },
    contentType: 'application/x-www-form-urlencoded',
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Striven authentication failed HTTP ' + code + ': ' +
      response.getContentText().slice(0, 600));
  }
  const body = JSON.parse(response.getContentText() || '{}');
  if (!body.access_token) throw new Error('Striven authentication returned no access_token.');
  const ttl = Math.max(60, Math.min(Number(body.expires_in || 3600) - 300, 3300));
  cache.put(TMIG.TOKEN_CACHE_KEY, body.access_token, ttl);
  return body.access_token;
}

function tmig_get_(path) {
  const response = UrlFetchApp.fetch(TMIG.API_BASE + path, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + tmig_token_(), Accept: 'application/json' },
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  const text = response.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('Striven GET ' + path + ' failed HTTP ' + code + ': ' + text.slice(0, 600));
  }
  return text ? JSON.parse(text) : null;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function tmig_clean_(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function tmig_objOf_(value) {
  return value && typeof value === 'object' ? value : {};
}

/** Case/underscore-insensitive property lookup; first non-empty alias wins. */
function tmig_first_(obj, aliases) {
  if (!obj || typeof obj !== 'object') return '';
  const keyMap = {};
  Object.keys(obj).forEach(function(k) { keyMap[k.toLowerCase().replace(/[^a-z0-9]/g, '')] = k; });
  for (let i = 0; i < aliases.length; i++) {
    const actual = keyMap[aliases[i].toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (actual === undefined) continue;
    const v = obj[actual];
    if (v !== null && v !== undefined && v !== '') return v;
  }
  return '';
}
