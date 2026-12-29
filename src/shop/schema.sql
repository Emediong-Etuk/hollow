-- A small shop. Several real business rules are deliberately NOT enforced here, as in many real apps:
-- nothing forces an order total to match its items, or a payment to match its order.
CREATE TABLE customers (
  id serial PRIMARY KEY,
  full_name text NOT NULL,
  email text NOT NULL UNIQUE,
  phone text,
  country text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE TABLE products (
  id serial PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL,
  price_cents integer NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  discontinued_at timestamptz
);
CREATE TABLE orders (
  id serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id),
  status text NOT NULL,
  currency text NOT NULL,
  subtotal_cents integer NOT NULL,
  discount_cents integer NOT NULL DEFAULT 0,
  shipping_cents integer NOT NULL DEFAULT 0,
  total_cents integer NOT NULL,
  placed_at timestamptz NOT NULL,
  shipped_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  note text
);
CREATE TABLE order_items (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  product_id integer NOT NULL REFERENCES products(id),
  quantity integer NOT NULL,
  unit_price_cents integer NOT NULL,
  line_total_cents integer NOT NULL
);
CREATE TABLE payments (
  id serial PRIMARY KEY,
  order_id integer NOT NULL REFERENCES orders(id),
  method text NOT NULL,
  status text NOT NULL,
  currency text NOT NULL,
  amount_cents integer NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE TABLE refunds (
  id serial PRIMARY KEY,
  payment_id integer NOT NULL REFERENCES payments(id),
  amount_cents integer NOT NULL,
  reason text,
  created_at timestamptz NOT NULL
);
CREATE TABLE stock_movements (
  id serial PRIMARY KEY,
  product_id integer NOT NULL REFERENCES products(id),
  order_id integer REFERENCES orders(id),
  kind text NOT NULL,
  quantity integer NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX orders_customer_idx ON orders(customer_id);
CREATE INDEX orders_placed_idx ON orders(placed_at);
CREATE INDEX order_items_order_idx ON order_items(order_id);
CREATE INDEX payments_order_idx ON payments(order_id);
CREATE INDEX stock_movements_product_idx ON stock_movements(product_id);
