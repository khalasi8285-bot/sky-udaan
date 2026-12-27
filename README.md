# Sky Udaan - 24/7 website banane ke step (sab free)

Sirf virtual coins. Is game me kabhi paisa (recharge, withdraw, inaam, coins bechna) mat jodna:
India me online money game par poori rok hai (Online Gaming Act 2025).
Public karne se pehle apne area ke niyam bhi dekh lo.

## 1. Database (Upstash) - iske bina users ka data mit jayega
1. upstash.com par account banao > Redis > Create Database (Free). Card mat jodo.
2. REST section se UPSTASH_REDIS_REST_URL aur UPSTASH_REDIS_REST_TOKEN copy karo.

## 2. Code GitHub par
1. github.com > New repository (naam: sky-udaan).
2. "uploading an existing file" > server.js, index.html, package.json upload karo > Commit.

## 3. Website live (Render)
1. render.com > GitHub se sign in > New > Web Service > apni repo chuno.
2. Language: Node | Build Command: npm install | Start Command: node server.js | Plan: Free
3. Environment Variables:
   - ADMIN_PASSWORD = apna lamba password
   - UPSTASH_REDIS_REST_URL = (step 1 se)
   - UPSTASH_REDIS_REST_TOKEN = (step 1 se)
4. Deploy. Link milega: https://<naam>.onrender.com
   Admin panel: https://<naam>.onrender.com/admin  (ID: admin)

## 4. 24/7 jaagta rahe
Free Render 15 minute koi na aaye to so jata hai.
uptimerobot.com (ya cron-job.org) par free monitor banao:
URL = https://<naam>.onrender.com/health , har 5 minute.
Free plan kabhi bhi restart ho sakta hai aur mahine ke 750 ghante milte hain (ek website ke liye kaafi).

## 5. Asli OTP SMS (optional)
Abhi DEMO mode hai: OTP screen par dikhta hai, isliye number ki sachchi jaanch NAHI hoti.
Asli SMS ke liye fast2sms.com par account, kam se kam 100 rupaye recharge, "Quick API" on karo,
aur Render me SMS_API_KEY = tumhari key daalo. Har SMS lagbhag 7 rupaye ka hai.

## Computer par chalana (test)
Node.js install karo, folder me: ADMIN_PASSWORD=test1234 node server.js
(Windows PowerShell: $env:ADMIN_PASSWORD="Udaan-UPXS371G-UV6"; node server.js) phir http://localhost:3000

## Game badalna
server.js ke upar CFG me: LOW_CHANCE (0.35), HIGH_SPREAD, WAIT_MS, START_BALANCE.
