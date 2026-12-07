const database = new Promise((resolve, reject) => {
  try {
    const request = indexedDB.open('riverline-journal', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('records');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Stats storage is blocked.'));
  } catch (error) { reject(error); }
});
database.catch(() => {});

export async function readJournalStore() {
  const db = await database;
  const store = db.transaction('records').objectStore('records');
  const read = key => new Promise((resolve, reject) => {
    const request = store.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const [active, logs] = await Promise.all([read('active'), read('logs')]);
  return { active: active ?? null, logs: Array.isArray(logs) ? logs : [] };
}

export async function writeJournalStore(values) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('records', 'readwrite');
    const store = transaction.objectStore('records');
    for (const [key, value] of Object.entries(values)) store.put(value, key);
    transaction.oncomplete = resolve;
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
  });
}
