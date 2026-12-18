export type TableStatus = 'available' | 'occupied' | 'waiting_bill' | 'reserved';

export type OrderStatus = 'received' | 'preparing' | 'ready' | 'served' | 'cancelled';

export type PaymentStatus = 'pending' | 'partially_paid' | 'paid' | 'refunded';

export interface Category {
  id: string;
  name: string;
  slug: string;
  icon: string;
  sort_order: number;
}

export interface MenuItem {
  id: string;
  category_id: string;
  name: string;
  description: string;
  price: number;
  rating: number;
  prep_time: number;
  is_veg: boolean;
  gradient: string;
  image_url: string | null;
  sort_order: number;
  is_available: boolean;
}

export interface RestaurantTable {
  id: number;
  status: TableStatus;
  seats: number;
  updated_at: string;
}

export interface Checkin {
  id: string;
  table_id: number;
  customer_name: string;
  mobile: string;
  dob: string | null;
  created_at: string;
}

export interface Order {
  id: string;
  table_id: number;
  customer_name: string;
  status: OrderStatus;
  subtotal: number;
  gst: number;
  grand_total: number;
  special_instructions: string;
  payment_method: string | null;
  payment_status: PaymentStatus;
  invoice_number: string;
  item_count: number;
  queue_number?: number;
  bill_generated?: boolean;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
  order_items?: OrderItem[];
}

export interface OrderItem {
  id: string;
  order_id: string;
  menu_item_id: string | null;
  name: string;
  quantity: number;
  price: number;
}

export interface Review {
  id: string;
  customer_name: string;
  rating: number;
  comment: string;
  dish: string | null;
  is_demo: boolean;
  created_at: string;
}

export interface CartItem {
  item: MenuItem;
  quantity: number;
}
