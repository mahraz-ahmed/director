// Shared identities: model wording can change, but an event occurrence and preparation day don't.
export const suggestionText = (text) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function eventIdentity(event) {
  return JSON.stringify([event.date, suggestionText(event.title), event.time || '', suggestionText(event.calendar)]);
}

export const suggestionScope = (idea) => JSON.stringify([idea.eventId, idea.due]);

export function alreadyHaveSuggestion(idea, items) {
  const title = suggestionText(idea.title);
  const words = new Set(title.split(' ').filter((w) => w.length > 2));
  return items.some((item) => {
    if (item.suggestion && suggestionScope(item.suggestion) === suggestionScope(idea)) return true;
    if (item.bucket !== 'task' || item.due !== idea.due) return false;
    const other = suggestionText(item.title);
    if (other === title) return true;
    const tokens = new Set(other.split(' ').filter((w) => w.length > 2));
    const common = [...words].filter((w) => tokens.has(w)).length;
    return common >= 3 && common / Math.max(words.size, tokens.size) >= 0.8;
  });
}
