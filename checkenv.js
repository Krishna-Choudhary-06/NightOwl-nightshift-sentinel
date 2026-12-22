const fs = require('fs');
const path = require('path');
const envPath = path.join(process.cwd(), '.env');
if (!fs.existsSync(envPath)) {
  console.log('MISSING .env');
  process.exit(1);
}
const lines = fs.readFileSync(envPath, 'utf8').split('\n');
for (const l of lines) {
  const m = l.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2];
}
const req = ['SONAR_HOST_URL', 'SONAR_TOKEN', 'SONAR_ORGANIZATION', 'SONAR_PROJECT_KEY', 'TIRION_EXECUTABLE'];
for (const k of req) {
  console.log(k + '=' + (process.env[k] !== undefined ? 'set' : 'unset'));
}
