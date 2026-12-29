// Sets one value in .env, keeping the rest of the file: node scripts/set-env.js NAME VALUE
const fs = require('fs');
const path = require('path');

function withValue(text, name, value) {
  if (/['\r\n]/.test(value)) throw new Error('The value cannot contain quotes or line breaks');
  const line = `${name}='${value}'`;
  const existing = new RegExp(`^${name}=.*$`, 'm');
  if (existing.test(text)) return text.replace(existing, () => line);
  return `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
}

if (require.main === module) {
  const file = path.join(__dirname, '..', '.env');
  const [, , name, value] = process.argv;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  fs.writeFileSync(file, withValue(text, name, value));
}

module.exports = { withValue };
