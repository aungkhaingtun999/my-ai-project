// Pure, integer-MMK split-bill planning. Does not mutate original order items.
export function splitBillEqually(totalKs, shareCount) {
  if (!Number.isSafeInteger(totalKs) || totalKs < 0) throw new TypeError('totalKs must be a non-negative safe integer');
  if (!Number.isSafeInteger(shareCount) || shareCount < 2 || shareCount > 100) throw new TypeError('shareCount must be an integer from 2 to 100');
  const base = Math.floor(totalKs / shareCount);
  const remainder = totalKs % shareCount;
  return Array.from({ length: shareCount }, (_, index) => base + (index < remainder ? 1 : 0));
}

export function buildSplitBillPlan(orderItems, bills, discountKs = 0) {
  if (!Array.isArray(orderItems) || !orderItems.length) throw new TypeError('orderItems are required');
  if (!Array.isArray(bills) || bills.length < 2 || bills.length > 100) throw new TypeError('At least two bills are required');
  if (!Number.isSafeInteger(discountKs) || discountKs < 0) throw new TypeError('discountKs must be a non-negative safe integer');
  const source = new Map();
  let orderSubtotal = 0;
  for (const item of orderItems) {
    if (!item || typeof item.id !== 'string' || !item.id || source.has(item.id) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < 1 ||
        !Number.isSafeInteger(item.unit_price_ks) || item.unit_price_ks < 0) throw new TypeError('Invalid or duplicate order item');
    const lineTotal = item.quantity * item.unit_price_ks;
    if (!Number.isSafeInteger(lineTotal)) throw new TypeError('Order item total exceeds safe integer range');
    source.set(item.id, { quantity: item.quantity, unit_price_ks: item.unit_price_ks, allocated: 0 });
    orderSubtotal += lineTotal;
  }
  if (!Number.isSafeInteger(orderSubtotal) || discountKs > orderSubtotal) throw new TypeError('Invalid order discount or subtotal');
  const seen = new Set();
  const planned = bills.map((bill, billIndex) => {
    const label = typeof bill?.label === 'string' ? bill.label.trim() : '';
    if (!label || label.length > 80 || !Array.isArray(bill.allocations) || !bill.allocations.length) throw new TypeError('Each bill needs a label and at least one item allocation');
    let subtotalKs = 0;
    const allocations = bill.allocations.map(allocation => {
      const sourceItem = source.get(allocation?.order_item_id);
      if (!sourceItem || !Number.isSafeInteger(allocation.quantity) || allocation.quantity < 1) throw new TypeError('Invalid bill item allocation');
      const key = billIndex + ':' + allocation.order_item_id;
      if (seen.has(key)) throw new TypeError('An order item may appear only once per bill');
      seen.add(key);
      sourceItem.allocated += allocation.quantity;
      if (sourceItem.allocated > sourceItem.quantity) throw new RangeError('Bill allocations exceed the original order item quantity');
      const amountKs = allocation.quantity * sourceItem.unit_price_ks;
      subtotalKs += amountKs;
      return { order_item_id: allocation.order_item_id, quantity: allocation.quantity, unit_price_ks: sourceItem.unit_price_ks, subtotal_ks: amountKs };
    });
    return { label, allocations, subtotal_ks: subtotalKs, discount_ks: 0, total_ks: 0 };
  });
  for (const item of source.values()) if (item.allocated !== item.quantity) throw new RangeError('Every original order quantity must be allocated exactly once');
  if (planned.reduce((sum, bill) => sum + bill.subtotal_ks, 0) !== orderSubtotal) throw new Error('Split bill subtotal reconciliation failed');
  // Largest-remainder apportionment: integer MMK discount shares sum exactly to the order discount.
  const denominator = BigInt(orderSubtotal || 1);
  const discount = BigInt(discountKs);
  const shares = planned.map((bill, index) => {
    const numerator = discount * BigInt(bill.subtotal_ks);
    return { index, amount: Number(numerator / denominator), remainder: numerator % denominator };
  });
  let assigned = shares.reduce((sum, share) => sum + share.amount, 0);
  shares.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : (a.remainder > b.remainder ? -1 : 1));
  for (let i = 0; assigned < discountKs; i++, assigned++) shares[i].amount++;
  for (const share of shares) planned[share.index].discount_ks = share.amount;
  for (const bill of planned) {
    const billDiscount=BigInt(bill.discount_ks), billSubtotal=BigInt(bill.subtotal_ks || 1);
    const itemShares=bill.allocations.map((item,index)=>{
      const numerator=billDiscount*BigInt(item.subtotal_ks);
      return {index,amount:Number(numerator/billSubtotal),remainder:numerator%billSubtotal};
    });
    let itemAssigned=itemShares.reduce((sum,x)=>sum+x.amount,0);
    itemShares.sort((a,b)=>a.remainder===b.remainder?a.index-b.index:(a.remainder>b.remainder?-1:1));
    for(let i=0;itemAssigned<bill.discount_ks;i++,itemAssigned++)itemShares[i].amount++;
    for(const share of itemShares)bill.allocations[share.index].discount_ks=share.amount;
    for(const item of bill.allocations)item.total_ks=item.subtotal_ks-item.discount_ks;
    bill.total_ks = bill.subtotal_ks - bill.discount_ks;
  }
  const reconciled = planned.reduce((sum, bill) => sum + bill.total_ks, 0);
  if (reconciled !== orderSubtotal - discountKs) throw new Error('Split bill total reconciliation failed');
  return planned;
}
