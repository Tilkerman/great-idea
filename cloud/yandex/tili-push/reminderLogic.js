function isLumiDaily(row) {
  return Boolean(row && (row.kind === 'lumi-daily' || row.id === 'lumi-daily'));
}

function ownerOf(device) {
  return String(device && device.owner || '').trim().toLowerCase();
}

function reminderId(row) {
  return row && row.id ? String(row.id) : '';
}

/** One device snapshot must never replace another device's future reminders. */
function applyDeviceReminders(prevReminders, incoming, now) {
  const nextIncoming = Array.isArray(incoming) ? incoming.filter((row) => reminderId(row)) : [];
  const incomingIds = new Set(nextIncoming.map((row) => reminderId(row)));
  const keepDue = (prevReminders || []).filter((row) => {
    if (!reminderId(row) || incomingIds.has(reminderId(row))) return false;
    if (isLumiDaily(row)) return false;
    return Number(row.fireAt) <= now;
  });
  return nextIncoming.concat(keepDue);
}

function unionOwnerTaskReminders(devices, owner) {
  const byId = new Map();
  if (!owner) return [];
  for (const device of Object.values(devices || {})) {
    if (!device || ownerOf(device) !== owner) continue;
    for (const row of device.reminders || []) {
      const id = reminderId(row);
      if (!id || isLumiDaily(row)) continue;
      const prev = byId.get(id);
      if (!prev || Number(row.fireAt) < Number(prev.fireAt)) byId.set(id, row);
    }
  }
  return [...byId.values()];
}

function stripDueTaskReminders(reminders, dueIds, now) {
  return (reminders || []).filter((row) => {
    const id = reminderId(row);
    if (!id) return false;
    if (isLumiDaily(row)) return true;
    if (dueIds.has(id) && Number(row.fireAt) <= now) return false;
    return true;
  });
}

module.exports = {
  isLumiDaily,
  ownerOf,
  applyDeviceReminders,
  unionOwnerTaskReminders,
  stripDueTaskReminders,
};
