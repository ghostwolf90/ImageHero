// 任務狀態由 service worker 串行更新，避免不同聊天分頁覆寫進度。
const HERO_STORAGE_KEY = 'heroProgress';
let heroQueue = Promise.resolve();

function heroDate(now = new Date()) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
}

function updateHero(action) {
  const operation = heroQueue.then(async () => {
    const stored = await chrome.storage.local.get(HERO_STORAGE_KEY);
    const previous = stored[HERO_STORAGE_KEY];
    const state = previous ? structuredClone(previous) : { xp: 0, days: 0, totalUses: 0, totalImports: 0, fateDone: 0 };
    const date = heroDate();
    if (state.day?.date !== date) {
      const fate = Number(date.slice(-2)) % 2 === 0 && typeof action.candidate === 'string' && action.candidate;
      state.day = { date, uses: 0, bonus: fate ? 'fate' : 'import', target: fate || null, bonusDone: false };
    }
    const day = state.day;
    const before = Number(day.uses >= 3) + Number(day.bonusDone);
    if (action.event === 'use') {
      state.totalUses++;
      day.uses = Math.min(3, day.uses + 1);
      if (!day.bonusDone && day.bonus === 'fate' && action.sticker === day.target) {
        day.bonusDone = true;
        state.fateDone++;
      }
    } else if (action.event === 'switch' && day.bonus === 'fate' && !day.bonusDone) {
      day.bonus = 'import';
      day.target = null;
    } else if (action.event === 'import' && Number.isSafeInteger(action.count) && action.count > 0) {
      state.totalImports += action.count;
      if (day.bonus === 'import') day.bonusDone = true;
    }
    const after = Number(day.uses >= 3) + Number(day.bonusDone);
    if (before === 0 && after > 0) {
      state.xp += 20;
      state.days++;
    }
    if (before < 2 && after === 2) state.xp += 10;
    if (JSON.stringify(previous) !== JSON.stringify(state)) {
      state.revision = (previous?.revision || 0) + 1;
      await chrome.storage.local.set({ [HERO_STORAGE_KEY]: state });
    }
    return state;
  });
  heroQueue = operation.catch(() => {});
  return operation;
}
