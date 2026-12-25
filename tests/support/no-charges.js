// Tests that are not about Image charges load this first; charges are covered by agent-marketing-charges.test.js.
const p = require.resolve("../../netlify/functions/lib/agent-marketing-charge-lib");
require.cache[p] = { id: p, filename: p, loaded: true, exports: {
  itemsFor: () => [], formatsFor: async (id, chosen) => chosen, quote: async () => ({ due: [], total: 0 }), charge: async () => ({ ok: true, images: 0 }),
  recharge: async () => ({ ok: true, images: 0 }), refund: async () => 0, delivered: async () => [],
} };
