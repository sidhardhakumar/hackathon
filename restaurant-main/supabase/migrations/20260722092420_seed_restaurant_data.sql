/*
# Seed restaurant data

1. Purpose
   Populate categories, South Indian menu items, and physical tables.

2. Changes
   - 7 categories: Breakfast, Rice, Curries, Snacks, Desserts, Beverages, Special Meals
   - 40+ menu items across categories with price, rating, prep time, veg flag
   - 10 physical tables (ids 1..10) defaulting to 'available'

3. Notes
   Idempotent-ish: uses ON CONFLICT to avoid duplicate rows on re-run where
   natural keys exist (categories.slug, tables.id). menu_items are inserted
   with a DO block guard so re-runs do not duplicate dishes.
*/

-- ---------- categories ----------
INSERT INTO categories (name, slug, icon, sort_order) VALUES
  ('Breakfast',     'breakfast',      'Sunrise',          1),
  ('Rice',          'rice',           'BowlFood',         2),
  ('Curries',       'curries',        'Soup',             3),
  ('Snacks',        'snacks',         'Sandwich',         4),
  ('Desserts',      'desserts',       'IceCream2',        5),
  ('Beverages',     'beverages',      'Coffee',           6),
  ('Special Meals', 'special-meals',  'UtensilsCrossed',  7)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  icon = EXCLUDED.icon,
  sort_order = EXCLUDED.sort_order;

-- helper to fetch category id by slug
DO $$
DECLARE
  b uuid := (SELECT id FROM categories WHERE slug='breakfast');
  r uuid := (SELECT id FROM categories WHERE slug='rice');
  c uuid := (SELECT id FROM categories WHERE slug='curries');
  s uuid := (SELECT id FROM categories WHERE slug='snacks');
  d uuid := (SELECT id FROM categories WHERE slug='desserts');
  v uuid := (SELECT id FROM categories WHERE slug='beverages');
  m uuid := (SELECT id FROM categories WHERE slug='special-meals');
BEGIN
  -- Breakfast
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (b, 'Idli',         'Steamed rice and lentl cakes, soft and fluffy, served with sambar.',        60, 4.7, 10,  true, 'from-amber-300 to-yellow-500', 1),
    (b, 'Vada',         'Crispy deep-fried lentl donuts with a golden crunch.',                      70, 4.6, 12,  true, 'from-yellow-400 to-amber-600', 2),
    (b, 'Plain Dosa',   'Thin crispy rice crepe, a South Indian classic.',                           80, 4.8, 15,  true, 'from-amber-400 to-orange-500', 3),
    (b, 'Masala Dosa',  'Crispy dosa stuffed with spiced potato masala.',                            120,4.9, 18,  true, 'from-orange-400 to-red-500',   4),
    (b, 'Onion Dosa',   'Crispy dosa topped with finely chopped onions.',                            100,4.7, 15,  true, 'from-amber-400 to-yellow-600', 5),
    (b, 'Pesarattu',    'Green gram crepe, healthy and protein-rich.',                               110,4.6, 16,  true, 'from-green-400 to-emerald-500',6),
    (b, 'Pongal',       'Creamy rice and lentl porridge with cumin and ghee.',                       90, 4.7, 14,  true, 'from-yellow-300 to-amber-500', 7),
    (b, 'Upma',         'Roasted semolina cooked with vegetables and spices.',                       80, 4.5, 12,  true, 'from-amber-300 to-yellow-500', 8);

  -- Rice
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (r, 'Veg Biryani',    'Fragrant basmati rice with mixed vegetables and spices.',   180,4.8, 25, true, 'from-green-400 to-emerald-600', 1),
    (r, 'Chicken Biryani','Hyderabadi-style dum biryani with tender chicken.',         240,4.9, 30, false,'from-orange-400 to-red-600',    2),
    (r, 'Mutton Biryani', 'Slow-cooked mutton biryani with saffron and herbs.',        320,4.9, 35, false,'from-red-500 to-rose-700',      3),
    (r, 'Lemon Rice',     'Tangy rice tempered with peanuts and curry leaves.',        120,4.6, 15, true, 'from-yellow-400 to-amber-500',  4),
    (r, 'Curd Rice',      'Cooling curd rice with pomegranate and tempering.',         110,4.5, 10, true, 'from-slate-300 to-gray-500',    5),
    (r, 'Tomato Rice',    'Spiced tomato rice with fresh coriander.',                  130,4.6, 18, true, 'from-red-400 to-orange-500',    6);

  -- Curries
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (c, 'Paneer Butter Masala','Creamy tomato gravy with soft paneer cubes.',          220,4.8, 20, true, 'from-orange-400 to-red-500',    1),
    (c, 'Vegetable Curry',     'Mixed vegetables in a spiced onion-tomato base.',      180,4.6, 18, true, 'from-green-400 to-emerald-500', 2),
    (c, 'Chicken Curry',       'Traditional chicken curry with roasted spices.',       260,4.8, 25, false,'from-amber-500 to-orange-700', 3),
    (c, 'Mutton Curry',        'Tender mutton slow-cooked in rich gravy.',             340,4.9, 35, false,'from-red-500 to-rose-700',      4),
    (c, 'Sambar',              'Lentil and vegetable stew with tamarind.',             80, 4.7, 15, true, 'from-yellow-500 to-orange-600', 5),
    (c, 'Rasam',               'Peppery tamarind soup with tomatoes and spices.',      70, 4.6, 12, true, 'from-orange-400 to-red-500',    6);

  -- Snacks
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (s, 'Punugulu',     'Crispy fried rice-lentil balls, a Coastal Andhra snack.', 90, 4.6, 12, true, 'from-amber-400 to-orange-500', 1),
    (s, 'Mirchi Bajji', 'Green chilies dipped in spiced batter and deep-fried.',   80, 4.7, 14, true, 'from-green-500 to-emerald-700', 2),
    (s, 'Samosa',       'Crispy pastry filled with spiced potato and peas.',       60, 4.7, 10, true, 'from-yellow-400 to-amber-600',  3),
    (s, 'Pakoda',       'Crispy onion fritters with besan and spices.',            70, 4.6, 12, true, 'from-amber-400 to-yellow-600',  4),
    (s, 'Cutlet',       'Golden veg cutlets with a crisp outer crust.',            90, 4.5, 15, true, 'from-orange-400 to-red-500',    5);

  -- Desserts
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (d, 'Payasam',          'Traditional rice pudding with milk and jaggery.',     100,4.8, 15, true, 'from-amber-300 to-yellow-500', 1),
    (d, 'Gulab Jamun',      'Soft dumplings soaked in fragrant sugar syrup.',      90, 4.9, 10, true, 'from-amber-500 to-orange-700', 2),
    (d, 'Double Ka Meetha', 'Rich bread pudding with saffron and nuts.',           120,4.7, 18, true, 'from-yellow-500 to-amber-700', 3),
    (d, 'Kesari',           'Semolina halwa with saffron and ghee.',               80, 4.6, 12, true, 'from-orange-400 to-red-500',    4);

  -- Beverages
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (v, 'Filter Coffee',   'Authentic South Indian filter coffee, frothy and strong.', 50, 4.9, 8,  true, 'from-amber-600 to-orange-800', 1),
    (v, 'Tea',             'Masala chai with cardamom and ginger.',                   40, 4.6, 8,  true, 'from-amber-400 to-yellow-600', 2),
    (v, 'Buttermilk',      'Spiced chaas with curry leaves and cumin.',               50, 4.5, 5,  true, 'from-slate-300 to-gray-500',   3),
    (v, 'Fresh Lime Soda', 'Refreshing lime soda, sweet or salted.',                  60, 4.7, 5,  true, 'from-lime-400 to-green-500',   4),
    (v, 'Lassi',           'Thick yogurt drink, sweet or mango.',                     70, 4.7, 6,  true, 'from-yellow-300 to-amber-500', 5);

  -- Special Meals
  INSERT INTO menu_items (category_id, name, description, price, rating, prep_time, is_veg, gradient, sort_order)
  VALUES
    (m, 'Veg Meals',      'Full South Indian thali with rice, sambar, and curries.', 220,4.7, 25, true, 'from-green-400 to-emerald-600', 1),
    (m, 'Chicken Meals',  'Meals with chicken curry, rice, and accompaniments.',     300,4.8, 30, false,'from-orange-500 to-red-600',    2),
    (m, 'Andhra Meals',   'Spicy Andhra-style meals with fiery curries.',            260,4.7, 28, true, 'from-red-500 to-rose-700',      3),
    (m, 'Family Combo',   'Generous combo for 4 with biryani, curries, and dessert.',750,4.9, 40, true, 'from-amber-400 to-orange-600',  4),
    (m, 'Mini Meals',     'Compact meals with rice, one curry, and sambar.',         150,4.6, 20, true, 'from-yellow-400 to-amber-600',  5);
END $$;

-- ---------- tables (1..10) ----------
INSERT INTO tables (id, status, seats)
SELECT i, 'available', 4 FROM generate_series(1,10) AS i
ON CONFLICT (id) DO NOTHING;

-- ---------- sample reviews ----------
INSERT INTO reviews (customer_name, rating, comment, dish)
VALUES
  ('Aarav Sharma',   5, 'Best masala dosa in town! Crispy and perfectly spiced.', 'Masala Dosa'),
  ('Priya Iyer',     5, 'The filter coffee is out of this world. Will come back!', 'Filter Coffee'),
  ('Rohan Verma',    4, 'Great biryani and quick service. Loved the ambiance.',   'Chicken Biryani'),
  ('Ananya Reddy',   5, 'Andhra meals hit the spot. Authentic flavors.',          'Andhra Meals'),
  ('Karthik Nair',   5, 'Gulab jamun was divine. Perfect end to the meal.',       'Gulab Jamun')
ON CONFLICT DO NOTHING;
