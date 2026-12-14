export const formatCurrency = (n: number): string =>
  `₹${n.toFixed(0)}`;

export const GST_RATE = 0.05;

export const calcTotals = (subtotal: number) => {
  const gst = subtotal * GST_RATE;
  const grandTotal = subtotal + gst;
  return { subtotal, gst, grandTotal };
};

export const timeAgo = (iso: string): string => {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
};

export const generateInvoiceNumber = (): string => {
  const d = new Date();
  const y = d.getFullYear().toString().slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const rand = Math.floor(Math.random() * 10000)
    .toString()
    .padStart(4, '0');
  return `INV${y}${m}${day}-${rand}`;
};
