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
 *   Logs Striven's JSON for an existing Item Group (schema reference).
 *
 * Steps 1-3 only read. Step 4 (create) writes to Striven and is switched off
 * only while the TMIG_ALLOW_* switches at the top are true.
 */

// One-time job switches. Set to false to block writes to Striven.
const TMIG_ALLOW_CREATE = true;     // create Item Groups
const TMIG_ALLOW_SO_UPDATE = true;  // add Item Groups to the Sales Order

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
  const sheet = tmig_linesSheet_(ss, linesSheetName);
  const lines = tmig_readLinesSheet_(sheet);
  const groups = tmig_buildProposal_(lines);
  const name = sheet.getName().replace(/Lines$/, 'Proposed Groups');
  tmig_writeProposalSheet_(ss, name, groups);
  Logger.log('Proposed Item Groups: ' + groups.length + ' -> ' + ss.getUrl());
  return groups.length;
}

function tmig_linesSheet_(ss, linesSheetName) {
  const sheet = linesSheetName
    ? ss.getSheetByName(linesSheetName)
    : ss.getSheets().filter(function(s) { return /Lines$/.test(s.getName()); })[0];
  if (!sheet) throw new Error('No "... Lines" tab found.');
  return sheet;
}

function tmig_readLinesSheet_(sheet) {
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
      locationId: header.indexOf('Inventory Location ID') >= 0 ? tmig_clean_(r[col('Inventory Location ID')]) : '',
      isHeader: String(r[col('Is Header')]).toUpperCase() === 'TRUE',
      groupName: tmig_clean_(r[col('Group Name')])
    };
  });

  return lines;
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
/* Create (writes to Striven - guarded)                                */
/* ------------------------------------------------------------------ */
/*
 * Step 3: tmig_planItemGroupCreation()      read only. Builds the "Create
 *         Plan" tab from the Lines tab and checks Striven for items that
 *         already use each name. Edit Create? / Name / Item Number there.
 * Step 4: (TMIG_ALLOW_CREATE at the top must be true)
 *         tmig_createFirstItemGroupOnly()   creates ONE group, reads it back.
 *         Check it in Striven, then
 *         tmig_createAllPlannedItemGroups() creates the remaining rows.
 * Rows that already have a Created Item ID, or whose name already exists in
 * Striven, are never created again.
 */

const TMIG_PLAN_SHEET = 'Create Plan';
const TMIG_PLAN_HEADER = ['Create?', 'New Item Group Name', 'Item Number',
  'Components (JSON)', 'Component Summary', 'Existing Striven Match', 'Note',
  'Status', 'Created Item ID'];
const TMIG_ITEM_TYPE_ITEM_GROUP = 5; // from GET /v1/items/42686

function tmig_planItemGroupCreation(linesSheetName) {
  const ss = tmig_spreadsheet_();
  const lines = tmig_readLinesSheet_(tmig_linesSheet_(ss, linesSheetName));
  const groups = tmig_buildProposal_(lines).filter(function(g) { return g.components.length; });
  if (!groups.length) throw new Error('No combinations with items found on the Lines tab.');

  const rows = groups.map(function(g) {
    let match = '';
    try {
      const found = tmig_findItemsByName_(g.name);
      match = found.length
        ? found.map(function(i) { return i.id + ' - ' + i.name; }).join('; ')
        : 'none';
    } catch (err) {
      match = 'CHECK FAILED: ' + String(err.message || err).slice(0, 300);
    }
    const components = g.components.map(function(c) {
      return { itemId: Number(c.itemId), name: c.itemName, qty: Number(c.qty) || 1,
        price: Number(c.price) || 0, locationId: c.locationId ? Number(c.locationId) : null };
    });
    const exists = match !== 'none' && match.indexOf('CHECK FAILED') !== 0;
    const duplicate = /^Same items as/.test(g.note);
    return [exists || duplicate ? 'NO' : 'YES', g.name, g.name,
      JSON.stringify(components),
      components.map(function(c) { return c.qty + ' x ' + c.name; }).join('\n'),
      match, g.note, exists ? 'EXISTS - skipped' : 'PLANNED', ''];
  });

  const sheet = tmig_resetSheet_(ss, TMIG_PLAN_SHEET);
  sheet.getRange(1, 1, 1, TMIG_PLAN_HEADER.length).setValues([TMIG_PLAN_HEADER]).setFontWeight('bold');
  sheet.getRange(2, 1, rows.length, TMIG_PLAN_HEADER.length).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(2, 1, rows.length, 3).setBackground('#fff8e1');
  Logger.log('Planned ' + rows.length + ' Item Groups -> ' + ss.getUrl());
  return rows.length;
}

function tmig_createFirstItemGroupOnly() {
  return tmig_createPlanned_(1);
}

function tmig_createAllPlannedItemGroups() {
  return tmig_createPlanned_(Infinity);
}

function tmig_createPlanned_(limit) {
  if (!TMIG_ALLOW_CREATE) {
    throw new Error('Creating is switched off: set TMIG_ALLOW_CREATE = true at the top of the script.');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('Another create run is in progress.');
  try {
    const ss = tmig_spreadsheet_();
    const sheet = ss.getSheetByName(TMIG_PLAN_SHEET);
    if (!sheet) throw new Error('Run tmig_planItemGroupCreation first.');
    const values = sheet.getDataRange().getValues();
    const header = values.shift();
    const col = function(name) {
      const i = header.indexOf(name);
      if (i < 0) throw new Error('Create Plan is missing column: ' + name);
      return i;
    };

    let created = 0;
    for (let r = 0; r < values.length && created < limit; r++) {
      const row = values[r];
      const rowNo = r + 2;
      const setStatus = function(text, id) {
        sheet.getRange(rowNo, col('Status') + 1).setValue(text);
        if (id) sheet.getRange(rowNo, col('Created Item ID') + 1).setValue(id);
        SpreadsheetApp.flush();
      };
      if (String(row[col('Create?')]).toUpperCase() !== 'YES') continue;
      if (tmig_clean_(row[col('Created Item ID')])) continue;

      const name = tmig_clean_(row[col('New Item Group Name')]);
      const itemNumber = tmig_clean_(row[col('Item Number')]) || name;
      if (!name) { setStatus('SKIPPED - no name'); continue; }

      // Fresh duplicate check right before writing.
      let existing;
      try {
        existing = tmig_findItemsByName_(name).concat(
          itemNumber !== name ? tmig_findItemsByName_(itemNumber) : []);
      } catch (err) {
        setStatus('NOT CREATED - name check failed: ' + String(err.message || err).slice(0, 200));
        continue;
      }
      if (existing.length) {
        setStatus('EXISTS - skipped (' + existing[0].id + ')', existing[0].id);
        continue;
      }

      const components = JSON.parse(row[col('Components (JSON)')] || '[]');
      if (!components.length) { setStatus('SKIPPED - no components'); continue; }

      const payload = {
        name: name,
        itemNumber: itemNumber,
        itemType: { id: TMIG_ITEM_TYPE_ITEM_GROUP },
        taxable: true,
        price: 0,
        cost: 0,
        active: true,
        groupItems: components.map(function(c) {
          return {
            item: { id: c.itemId },
            qty: c.qty,
            price: c.price,
            inventoryLocation: c.locationId ? { id: c.locationId } : null
          };
        })
      };

      let response;
      try {
        response = tmig_send_('post', '/v1/items', payload);
      } catch (err) {
        setStatus('FAILED - ' + String(err.message || err).slice(0, 400));
        continue;
      }
      const newId = tmig_idFromResponse_(response);
      created++;
      if (!newId) {
        setStatus('CREATED? - no ID returned: ' + JSON.stringify(response).slice(0, 300));
        continue;
      }

      // Read back and verify the components landed.
      const check = tmig_get_('/v1/items/' + newId) || {};
      const got = (check.groupItems || []).map(function(g) {
        return (g.item && g.item.id) + 'x' + g.qty;
      }).sort().join('|');
      const want = components.map(function(c) { return c.itemId + 'x' + c.qty; }).sort().join('|');
      setStatus(got === want ? 'CREATED + VERIFIED' : 'CREATED - components differ: ' + got, newId);
      Logger.log('Created ' + newId + ' ' + name);
    }
    Logger.log('Created ' + created + ' Item Group(s). ' + ss.getUrl());
    return created;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Read-only sanity check for the duplicate-name guard: "Venting Package"
 * (item 42686) exists, so it must be found. Run before creating anything.
 */
function tmig_testNameCheck() {
  const raw = tmig_send_('post', '/v1/items/search', { Name: 'Venting Package', PageIndex: 0, PageSize: 100 });
  const list = Array.isArray(raw) ? raw : (raw && (raw.data || raw.Data || raw.items || raw.Items)) || [];
  Logger.log('Search returned ' + list.length + ' item(s); keys: ' + Object.keys(raw || {}).join(', '));
  Logger.log('First results: ' + JSON.stringify(list.slice(0, 5)).slice(0, 1500));
  const found = tmig_findItemsByName_('Venting Package');
  const ok = found.some(function(i) { return Number(i.id) === 42686; });
  Logger.log(ok ? 'NAME CHECK OK - found 42686 Venting Package.'
    : 'NAME CHECK NOT WORKING - 42686 was not found. Do not create yet.');
  return ok;
}

/** Exact (case-insensitive) name or item number matches among Striven items. */
function tmig_findItemsByName_(name) {
  const json = tmig_send_('post', '/v1/items/search', {
    Name: name, PageIndex: 0, PageSize: 100
  });
  const list = Array.isArray(json) ? json
    : (json && (json.data || json.Data || json.items || json.Items)) || [];
  if (!Array.isArray(list)) throw new Error('Unexpected search response: ' + JSON.stringify(json).slice(0, 200));
  const target = tmig_clean_(name).toLowerCase();
  return list.filter(function(i) {
    return [i.name, i.Name, i.itemNumber, i.ItemNumber].some(function(v) {
      return tmig_clean_(v).toLowerCase() === target;
    });
  }).map(function(i) {
    return { id: i.id || i.Id, name: i.name || i.Name };
  });
}

function tmig_idFromResponse_(response) {
  if (typeof response === 'number') return response;
  if (/^\d+$/.test(tmig_clean_(response))) return Number(response);
  if (response && typeof response === 'object') {
    return Number(tmig_first_(response, ['id', 'Id', 'itemId', 'ItemId'])) || 0;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Add the new Item Groups to the Sales Order (writes - guarded)       */
/* ------------------------------------------------------------------ */
/*
 * Step 5: tmig_planAddPackagesToSalesOrder29267()   read only.
 *         Saves a full backup of the order to "SO <id> Backup" and writes
 *         "SO Add Plan": one new line per created Item Group (Created Item ID
 *         on the Create Plan tab) that is not already on the order. Qty,
 *         Price and Add? are editable.
 * Step 6: (TMIG_ALLOW_SO_UPDATE at the top must be true)
 *         tmig_addPackagesToSalesOrder29267()
 *         Re-reads the order, appends the planned lines, keeps EVERY existing
 *         line (with its id) unchanged, saves, then reads the order back and
 *         checks that all original lines are still there.
 */

const TMIG_SO_PLAN_SHEET = 'SO Add Plan';
const TMIG_SO_PLAN_HEADER = ['Add?', 'Item Group ID', 'Item Group Name', 'Description',
  'Qty', 'Price', 'Components (JSON)', 'Status'];

function tmig_planAddPackagesToSalesOrder29267() {
  return tmig_planAddPackagesToSalesOrder(29267);
}

function tmig_addPackagesToSalesOrder29267() {
  return tmig_addPackagesToSalesOrder(29267);
}

function tmig_planAddPackagesToSalesOrder(orderId) {
  const id = tmig_orderIdOrDefault_(orderId);
  const ss = tmig_spreadsheet_();
  const order = tmig_get_('/v1/sales-orders/' + id) || {};
  tmig_backupOrder_(ss, id, order);

  const lineIds = tmig_lineItemsOf_(order).map(function(l) { return String(l.id); });

  const plan = ss.getSheetByName(TMIG_PLAN_SHEET);
  if (!plan) throw new Error('No Create Plan tab - create the Item Groups first.');
  const values = plan.getDataRange().getValues();
  const header = values.shift();
  const c = function(n) { return header.indexOf(n); };

  const rows = [];
  values.forEach(function(r) {
    const groupId = tmig_clean_(r[c('Created Item ID')]);
    if (!groupId) return;
    const components = JSON.parse(r[c('Components (JSON)')] || '[]');
    const total = Math.round(components.reduce(function(sum, x) {
      return sum + (Number(x.price) || 0) * (Number(x.qty) || 1);
    }, 0) * 100) / 100;
    const already = tmig_appendedLineOnOrder_(id, groupId, lineIds);
    rows.push([already ? 'NO' : 'YES', groupId, r[c('New Item Group Name')],
      r[c('New Item Group Name')], 1, total, JSON.stringify(components),
      already ? 'ALREADY ON ORDER' : 'PLANNED']);
  });
  if (!rows.length) throw new Error('No created Item Groups (Created Item ID) on the Create Plan tab.');

  const sheet = tmig_resetSheet_(ss, TMIG_SO_PLAN_SHEET);
  sheet.getRange(1, 1, 1, TMIG_SO_PLAN_HEADER.length).setValues([TMIG_SO_PLAN_HEADER]).setFontWeight('bold');
  sheet.getRange(2, 1, rows.length, TMIG_SO_PLAN_HEADER.length).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(2, 1, rows.length, 1).setBackground('#fff8e1');
  sheet.getRange(2, 4, rows.length, 3).setBackground('#fff8e1');
  Logger.log('Order ' + id + ' has ' + tmig_lineItemsOf_(order).length + ' lines. Planned ' +
    rows.filter(function(r) { return r[0] === 'YES'; }).length + ' new line(s). ' + ss.getUrl());
  return rows.length;
}

/**
 * Read only. Builds exactly what tmig_addPackagesToSalesOrder29267 would save
 * and logs it: lines to be appended and any existing line that must be
 * pointed at a matching new Item Group. Nothing is written to Striven.
 */
function tmig_previewOrderSave29267() {
  const plan = tmig_buildOrderSave_(29267, tmig_spreadsheet_());
  tmig_logOrderSave_(plan);
  return plan.toAdd.length;
}

function tmig_addPackagesToSalesOrder(orderId) {
  const id = tmig_orderIdOrDefault_(orderId);
  if (!TMIG_ALLOW_SO_UPDATE) {
    throw new Error('Order updates are switched off: set TMIG_ALLOW_SO_UPDATE = true at the top of the script.');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw new Error('Another update is in progress.');
  try {
    const ss = tmig_spreadsheet_();
    const plan = tmig_buildOrderSave_(id, ss);
    tmig_logOrderSave_(plan);
    if (!plan.toAdd.length) { Logger.log('Nothing to add.'); return 0; }
    tmig_backupOrder_(ss, id, plan.order);

    const saved = tmig_send_('post', '/v1/sales-orders', plan.payload);
    const savedId = tmig_idFromResponse_(saved);
    if (savedId && savedId !== id) {
      throw new Error('STOP: Striven saved to a different order ID ' + savedId +
        ' instead of updating ' + id + '. Check Striven; backup is on the "SO ' + id + ' Backup" tab.');
    }

    // Read back: every original line still there with the same description,
    // qty, price and component items; item id is the original or the
    // matching new group it was pointed at.
    const after = tmig_lineItemsOf_(tmig_get_('/v1/sales-orders/' + id) || {});
    const afterById = {};
    after.forEach(function(l) { afterById[String(l.id)] = l; });
    const problems = [];
    plan.existing.forEach(function(l) {
      const a = afterById[String(l.id)];
      const expectedItem = String(plan.repointed[String(l.id)] || (l.item && l.item.id));
      if (!a) { problems.push('line ' + l.id + ' missing'); return; }
      if (String(a.item && a.item.id) !== expectedItem) problems.push('line ' + l.id + ' item');
      if (Number(a.qty) !== Number(l.qty) || Number(a.price) !== Number(l.price)) problems.push('line ' + l.id + ' qty/price');
      if (tmig_clean_(a.description) !== tmig_clean_(l.description)) problems.push('line ' + l.id + ' description');
      if (tmig_childKey_(a) !== tmig_childKey_(l)) problems.push('line ' + l.id + ' components');
    });
    const originalIds = plan.existing.map(function(l) { return String(l.id); });
    const newLines = after.filter(function(l) { return originalIds.indexOf(String(l.id)) < 0; });
    const ok = problems.length
      ? 'CHECK ORDER - ' + problems.join(', ') + ' (originals on the backup tab)'
      : 'ADDED + VERIFIED (' + plan.existing.length + ' original lines intact)';
    const sheet = ss.getSheetByName(TMIG_SO_PLAN_SHEET);
    const statusCol = TMIG_SO_PLAN_HEADER.indexOf('Status') + 1;
    const props = PropertiesService.getScriptProperties();
    plan.toAdd.forEach(function(line, n) {
      const added = newLines.filter(function(l) { return String(l.item && l.item.id) === String(line.item.id); })[0];
      if (added) props.setProperty(tmig_appendedKey_(id, line.item.id), String(added.id));
      sheet.getRange(plan.rowsAdded[n], statusCol).setValue(
        added ? ok + ' - new line ' + added.id : 'NOT FOUND ON ORDER AFTER SAVE');
    });
    Logger.log('Order ' + id + ': ' + plan.existing.length + ' lines before, ' + after.length + ' after. ' + ok);
    return plan.toAdd.length;
  } finally {
    lock.releaseLock();
  }
}

/** Remembers which order line this tool appended for each group (no duplicates on re-run). */
function tmig_appendedKey_(orderId, groupId) {
  return 'TMIG_APPENDED_' + orderId + '_' + groupId;
}

function tmig_appendedLineOnOrder_(orderId, groupId, lineIds) {
  const lineId = PropertiesService.getScriptProperties().getProperty(tmig_appendedKey_(orderId, groupId));
  return !!lineId && lineIds.indexOf(String(lineId)) >= 0;
}

/** Sorted "itemId x qty" list of a line's group components. */
function tmig_childKey_(line) {
  return (tmig_first_(line, ['itemGroupLineItems', 'groupItems']) || []).map(function(c) {
    return String(c.item && c.item.id) + 'x' + Number(c.qty);
  }).sort().join('|');
}

function tmig_childIds_(list) {
  return (list || []).map(function(c) { return String(c.item && c.item.id); }).sort().join('|');
}

/**
 * Builds the full order payload: every existing line kept as-is, plus the
 * planned new lines. Striven rejects a save if a group line's component item
 * ids differ from that group's setup, so a line like that is pointed at the
 * created Item Group with exactly its components (everything else on the
 * line unchanged). If no such group exists, it stops.
 */
function tmig_buildOrderSave_(id, ss) {
  const sheet = ss.getSheetByName(TMIG_SO_PLAN_SHEET);
  if (!sheet) throw new Error('Run tmig_planAddPackagesToSalesOrder29267 first.');
  const values = sheet.getDataRange().getValues();
  const header = values.shift();
  const c = function(n) {
    const i = header.indexOf(n);
    if (i < 0) throw new Error('SO Add Plan is missing column: ' + n);
    return i;
  };

  const order = tmig_get_('/v1/sales-orders/' + id) || {};
  if (Number(tmig_first_(order, ['id', 'Id'])) !== id) throw new Error('Order ' + id + ' not returned.');
  const existing = tmig_lineItemsOf_(order);
  const template = existing[0] || {};

  // Created groups (from the Create Plan tab), keyed by component signature.
  const createdByKey = {};
  const createPlan = ss.getSheetByName(TMIG_PLAN_SHEET);
  if (createPlan) {
    const cv = createPlan.getDataRange().getValues();
    const ch = cv.shift();
    cv.forEach(function(r) {
      const gid = tmig_clean_(r[ch.indexOf('Created Item ID')]);
      if (!gid) return;
      const comps = JSON.parse(r[ch.indexOf('Components (JSON)')] || '[]');
      const key = comps.map(function(x) { return x.itemId + 'x' + Number(x.qty); }).sort().join('|');
      createdByKey[key] = { id: Number(gid), name: r[ch.indexOf('New Item Group Name')] };
    });
  }

  // Check each existing group line against its group's setup in Striven.
  const groupCache = {};
  const repointed = {};
  const changes = [];
  const payloadLines = existing.map(function(l) {
    const children = l.itemGroupLineItems || [];
    if (!children.length || !(l.item && l.item.id)) return l;
    const gid = String(l.item.id);
    if (!groupCache[gid]) groupCache[gid] = tmig_get_('/v1/items/' + gid) || {};
    if (tmig_childIds_(groupCache[gid].groupItems) === tmig_childIds_(children)) return l;
    const match = createdByKey[tmig_childKey_(l)];
    if (!match) {
      throw new Error('STOP: line ' + l.id + ' ("' + l.description + '") uses group ' + gid +
        ' with different items, and no created Item Group has exactly its items. Nothing was saved.');
    }
    repointed[String(l.id)] = match.id;
    changes.push('line ' + l.id + ' "' + l.description + '": item ' + gid + ' -> ' + match.id +
      ' (' + match.name + '); description, items, qty and prices unchanged');
    const copy = JSON.parse(JSON.stringify(l));
    copy.item = { id: match.id };
    return copy;
  });

  const toAdd = [];
  const rowsAdded = [];
  const existingIds = existing.map(function(l) { return String(l.id); });
  values.forEach(function(r, i) {
    if (String(r[c('Add?')]).toUpperCase() !== 'YES') return;
    const groupId = tmig_clean_(r[c('Item Group ID')]);
    if (tmig_appendedLineOnOrder_(id, groupId, existingIds)) return; // appended by an earlier run
    const components = JSON.parse(r[c('Components (JSON)')] || '[]');
    toAdd.push({
      item: { id: Number(groupId) },
      description: tmig_clean_(r[c('Description')]) || tmig_clean_(r[c('Item Group Name')]),
      qty: Number(r[c('Qty')]) || 1,
      price: Number(r[c('Price')]) || 0,
      taxable: template.taxable !== undefined ? template.taxable : true,
      class: template.class || null,
      itemGroupLineItems: components.map(function(x) {
        return {
          item: { id: x.itemId },
          qty: x.qty,
          price: x.price,
          class: template.class || null,
          inventoryLocation: x.locationId ? { id: x.locationId } : null
        };
      })
    });
    rowsAdded.push(i + 2);
  });

  const payload = JSON.parse(JSON.stringify(order));
  const key = ['lineItems', 'LineItems'].filter(function(k) { return Array.isArray(payload[k]); })[0] || 'lineItems';
  payload[key] = payloadLines.concat(toAdd);

  return { order: order, existing: existing, payload: payload, toAdd: toAdd,
    rowsAdded: rowsAdded, repointed: repointed, changes: changes };
}

function tmig_logOrderSave_(plan) {
  Logger.log('Existing lines: ' + plan.existing.length + ' (all kept).');
  Logger.log(plan.changes.length
    ? 'Existing lines that must point at a matching group for Striven to accept the save:\n  ' + plan.changes.join('\n  ')
    : 'No existing line needs changing.');
  Logger.log('Lines to append: ' + plan.toAdd.length + '\n  ' + plan.toAdd.map(function(l) {
    return l.item.id + ' ' + l.description + ' qty ' + l.qty + ' @ ' + l.price;
  }).join('\n  '));
}

/** Run button passes no ID (or an event object): default to SO 29267. */
function tmig_orderIdOrDefault_(orderId) {
  const id = (typeof orderId === 'number' || typeof orderId === 'string') ? Number(orderId) : 29267;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid Sales Order ID: ' + orderId);
  return id;
}

function tmig_backupOrder_(ss, id, order) {
  const sheet = ss.getSheetByName('SO ' + id + ' Backup') || ss.insertSheet('SO ' + id + ' Backup');
  const json = JSON.stringify(order);
  const chunks = [];
  for (let i = 0; i < json.length; i += 45000) chunks.push([json.slice(i, i + 45000)]);
  sheet.insertRowsBefore(1, chunks.length + 1);
  sheet.getRange(1, 1).setValue('Backup ' + new Date().toISOString() + ' (' + chunks.length + ' part(s), read top-down)');
  sheet.getRange(2, 1, chunks.length, 1).setValues(chunks);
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
    locationId: tmig_clean_(tmig_first_(tmig_objOf_(tmig_first_(raw, ['inventoryLocation', 'InventoryLocation'])), ['id', 'Id'])),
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
  return tmig_clean_((line.description || line.itemName).split(/\r?\n/)[0]).replace(/\s+/g, ' ');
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
    'Description', 'Qty', 'Price', 'Line Type', 'Inventory Location ID', 'Is Header', 'Group Name'];
  const rows = lines.map(function(l) {
    return [l.lineNo, l.lineId, l.parentLineId, l.itemId, l.itemName,
      l.description, l.qty, l.price, l.typeName, l.locationId, l.isHeader, l.groupName];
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

function tmig_send_(method, path, body) {
  const response = UrlFetchApp.fetch(TMIG.API_BASE + path, {
    method: method,
    headers: { Authorization: 'Bearer ' + tmig_token_(), Accept: 'application/json' },
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  const code = response.getResponseCode();
  const text = response.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error('Striven ' + method.toUpperCase() + ' ' + path + ' failed HTTP ' + code + ': ' + text.slice(0, 600));
  }
  try { return text ? JSON.parse(text) : null; } catch (err) { return text; }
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
