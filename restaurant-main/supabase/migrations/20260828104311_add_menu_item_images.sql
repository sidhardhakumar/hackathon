/*
# Add image_url column to menu_items

1. Modified Tables
- `menu_items`: added `image_url` column (text, nullable) to store a food photo URL per dish.
2. Data Updates
- Each menu item is assigned a relevant food photograph from Pexels (license-free stock).
3. Security
- No RLS policy changes. Existing policies remain intact.
4. Notes
- The column is nullable so items without a photo still work.
- The frontend will fall back to the gradient if image_url is null.
*/

ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_url text;

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422123/pexels-photo-20422123.jpeg' WHERE name = 'Idli';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422131/pexels-photo-20422131.jpeg' WHERE name = 'Vada';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422133/pexels-photo-20422133.jpeg' WHERE name = 'Plain Dosa';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422138/pexels-photo-20422138.jpeg' WHERE name = 'Masala Dosa';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422129/pexels-photo-20422129.jpeg' WHERE name = 'Onion Dosa';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422126/pexels-photo-20422126.jpeg' WHERE name = 'Pesarattu';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422121/pexels-photo-20422121.jpeg' WHERE name = 'Pongal';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/20422130/pexels-photo-20422130.jpeg' WHERE name = 'Upma';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/4439740/pexels-photo-4439740.jpeg' WHERE name = 'Veg Biryani';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/9609840/pexels-photo-9609840.jpeg' WHERE name = 'Chicken Biryani';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/9609860/pexels-photo-9609860.jpeg' WHERE name = 'Mutton Biryani';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/34159107/pexels-photo-34159107.jpeg' WHERE name = 'Lemon Rice';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/9609868/pexels-photo-9609868.jpeg' WHERE name = 'Curd Rice';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/9609869/pexels-photo-9609869.jpeg' WHERE name = 'Tomato Rice';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/34217287/pexels-photo-34217287.jpeg' WHERE name = 'Punugulu';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/35066805/pexels-photo-35066805.jpeg' WHERE name = 'Mirchi Bajji';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/14883759/pexels-photo-14883759.jpeg' WHERE name = 'Samosa';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/23266987/pexels-photo-23266987.jpeg' WHERE name = 'Pakoda';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/23286188/pexels-photo-23286188.jpeg' WHERE name = 'Cutlet';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/2474661/pexels-photo-2474661.jpeg' WHERE name = 'Paneer Butter Masala';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/35267290/pexels-photo-35267290.jpeg' WHERE name = 'Vegetable Curry';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/37485643/pexels-photo-37485643.jpeg' WHERE name = 'Chicken Curry';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/38298121/pexels-photo-38298121.jpeg' WHERE name = 'Mutton Curry';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/13823417/pexels-photo-13823417.jpeg' WHERE name = 'Sambar';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/10508207/pexels-photo-10508207.jpeg' WHERE name = 'Rasam';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/8887011/pexels-photo-8887011.jpeg' WHERE name = 'Payasam';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/11887844/pexels-photo-11887844.jpeg' WHERE name = 'Gulab Jamun';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/37294501/pexels-photo-37294501.jpeg' WHERE name = 'Double Ka Meetha';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/14774070/pexels-photo-14774070.jpeg' WHERE name = 'Kesari';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/6659/coffee-cup-mug-cafe.jpg' WHERE name = 'Filter Coffee';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/18413481/pexels-photo-18413481.jpeg' WHERE name = 'Tea';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/7843123/pexels-photo-7843123.jpeg' WHERE name = 'Buttermilk';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/30025211/pexels-photo-30025211.jpeg' WHERE name = 'Fresh Lime Soda';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/14679166/pexels-photo-14679166.jpeg' WHERE name = 'Lassi';

UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/35008222/pexels-photo-35008222.jpeg' WHERE name = 'Veg Meals';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/33430559/pexels-photo-33430559.jpeg' WHERE name = 'Chicken Meals';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/29148133/pexels-photo-29148133.jpeg' WHERE name = 'Andhra Meals';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/37420999/pexels-photo-37420999.jpeg' WHERE name = 'Family Combo';
UPDATE menu_items SET image_url = 'https://images.pexels.com/photos/5775684/pexels-photo-5775684.jpeg' WHERE name = 'Mini Meals';
