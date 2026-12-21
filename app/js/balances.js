// Share the same cent amounts across Home, Clients, invoices and Stats.
export const signedPayment = p => p.type === 'refund' ? -Math.abs(p.amount) : p.amount;
export const finalInvoice = i => i.status !== 'void' && (!i.kind || i.kind === 'final');

export function appliedAmounts(receipts, today) {
  const amounts = new Map();
  for (const p of receipts) {
    if (!p.invoice_id || p.date > today) continue;
    amounts.set(p.invoice_id, (amounts.get(p.invoice_id) || 0) + signedPayment(p));
  }
  return amounts;
}

export function settlement(i, amounts, today) {
  const applied = amounts.get(i.id) || 0;
  // A mark-paid action covers only the remainder. Imported settlements already
  // have their own transactions, possibly on several different dates.
  const payment = i.status === 'paid' && !i.ledger_paid && !(i.paid > today)
    ? Math.max(0, i.total - applied) : 0;
  const paid = Math.max(0, applied + payment);
  return { payment, paid, amount: Math.max(0, i.total - paid) };
}
