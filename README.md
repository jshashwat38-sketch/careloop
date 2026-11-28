# CareLoop

Medication and vitals bridge for aging parents in India.
Tagline: "We don't lock the phone. We loop the family in."

## Local Development
1. Copy `.env.example` to `.env` and set `GEMINI_API_KEY`.
2. Run `node local-server.js` and open `http://localhost:3000`.

## Deployment
- **Database & Media**: Supabase (`supabase/schema.sql`)
- **Frontend & AI Serverless APIs**: Vercel (`index.html`, `api/scan-prescription.js`, `api/find-1mg.js`)
