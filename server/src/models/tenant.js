// Every record carries tenantId. One deployment serves one business (its own database and accounts), and the
// same code serves every business, so the field and the indexes are there from day one.
export const tenantField = { tenantId: { type: String, required: true, index: true } };
