# ALSAQQAF LOGISTICS LLC — Shop Expenses Website

This is the real React + Supabase version of the approved dashboard design.

## What is included
- Same black / matte-red sidebar and bright white dashboard.
- Uploaded ALSAQQAF LOGISTICS logo in the top-left.
- Separate Shop Repairs and Other Expenses pages, totals, and histories.
- Add, edit, delete, search, and mark shop repairs paid.
- Private management login and database-backed storage.
- Supabase Row Level Security: only users explicitly added to `management_users` can access expense records.

## Important before going live
The project files are ready, but the website is NOT connected to a live database or published yet. You must connect your Supabase project and deploy it.

## 1. Set up Supabase
1. Open your Supabase project.
2. Go to SQL Editor.
3. Open `supabase-setup.sql` from this folder, copy all of it, and run it.
4. In Supabase, go to Authentication > Providers > Email. Keep email/password enabled. For a private management site, do not enable public sign-ups.
5. Go to Authentication > Users and create your management login (or use the existing login you want to authorize).
6. Copy that user's UUID.
7. In SQL Editor, run this, replacing the sample UUID:
   `insert into public.management_users (user_id) values ('PASTE-AUTH-USER-UUID-HERE');`
8. In Project Settings > API, copy the Project URL and the `anon` / publishable key. Never use the `service_role` key in this website.

## 2. Connect the project
1. Extract this ZIP.
2. Create a file named `.env` in the main project folder (same level as package.json).
3. Copy the two lines from `.env.example` into `.env`.
4. Replace the sample values with your Supabase Project URL and anon key.

## 3. Test on your computer
Install Node.js LTS if it is not already installed.
Open a terminal in this project folder and run:
   npm install
   npm run dev
Open the local address Vite prints (usually http://localhost:5173).

## 4. Publish with Vercel
1. Upload this project folder to a new GitHub repository.
2. In Vercel choose Add New > Project and import that GitHub repository.
3. Add these Environment Variables in Vercel:
   - VITE_SUPABASE_URL
   - VITE_SUPABASE_ANON_KEY
4. Deploy. Vercel will detect Vite automatically.
5. After deployment, test the login and create a test expense.

## Security notes
- Do not put a Supabase service-role key in `.env` or Vercel environment variables prefixed with `VITE_`.
- The anon key is designed to be public; the SQL policies enforce authorization.
- Do not share the management login password.
- This starter uses email/password login and the management_users allowlist.

## Current limitations
- No automatic backups or export yet.
- No weekly statements/payment tracking yet.
- No multi-user roles beyond the authorized management allowlist.
- Expenses are stored permanently in Supabase once connected; the preview/demo data from the ChatGPT mockup is not automatically imported.
