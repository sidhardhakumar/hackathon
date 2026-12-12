-- Run manually in the Supabase SQL editor AFTER creating the user in
-- Authentication -> Users. Replace the email below.
-- Use role 'chef' instead of 'admin' for kitchen-only staff.

INSERT INTO staff (user_id, role)
SELECT id, 'admin' FROM auth.users WHERE email = 'you@example.com'
ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role;
