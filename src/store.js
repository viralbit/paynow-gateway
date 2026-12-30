'use strict';

/**
 * Simple in-memory transaction store.
 *
 * NOTE: On Render's free tier, instances restart on deploy and sleep after inactivity,
 * which clears in-memory state. For production persistence, replace these methods
 * with PostgreSQL, MongoDB, or SQLite calls keeping the same interface.
 */
function createTransactionStore() {
  const transactions = new Map();

  return {
    save(tx) {
      const now = new Date().toISOString();
      const record = {
        ...tx,
        createdAt: tx.createdAt || now,
        updatedAt: now,
      };
      transactions.set(record.reference, record);
      return record;
    },

    get(reference) {
      return transactions.get(reference) || null;
    },

    update(reference, patch) {
      const existing = transactions.get(reference);
      if (!existing) return null;
      const updated = {
        ...existing,
        ...patch,
        reference: existing.reference,
        updatedAt: new Date().toISOString(),
      };
      transactions.set(reference, updated);
      return updated;
    },

    list() {
      return Array.from(transactions.values()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
    },

    clear() {
      transactions.clear();
    },
  };
}

module.exports = { createTransactionStore };
