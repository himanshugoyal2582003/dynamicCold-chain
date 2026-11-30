# 1. Start AI/ML Service (port 8000)
npm run dev:aiml

# 2. Start Main Backend (port 4000)
npm run dev:backend

npm run db:migrate

# 3. Start IoT Simulator & Hardware Portal (port 3001)
npm run dev:iot

# 4. Start Main Driver & Fleet App (port 3000)
npm run dev:frontend