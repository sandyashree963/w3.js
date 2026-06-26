const assert = require('assert');
const { validateEmail, validatePassword, validateUser } = require('./userValidator');

// Helper to run a test block manually
function test(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    console.error(`✗ ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log('Running User Validator Tests manually...');

// validateEmail tests
test('validateEmail should return true for valid emails', () => {
  assert.strictEqual(validateEmail('test@example.com'), true);
  assert.strictEqual(validateEmail('user.name+tag@domain.co.uk'), true);
});

test('validateEmail should return false for invalid emails', () => {
  assert.strictEqual(validateEmail('testexample.com'), false);
  assert.strictEqual(validateEmail('test@'), false);
  assert.strictEqual(validateEmail('test@example'), false);
  assert.strictEqual(validateEmail(null), false);
  assert.strictEqual(validateEmail(123), false);
});

// validatePassword tests
test('validatePassword should return true for valid passwords', () => {
  assert.strictEqual(validatePassword('validPass123'), true);
});

test('validatePassword should return false for passwords shorter than 8 characters', () => {
  assert.strictEqual(validatePassword('short1'), false);
});

test('validatePassword should return false for passwords without numbers', () => {
  assert.strictEqual(validatePassword('noNumbersHere'), false);
});

test('validatePassword should return false for passwords without letters', () => {
  assert.strictEqual(validatePassword('1234567890'), false);
});

// validateUser tests
test('validateUser should return isValid true for a valid user object', () => {
  const result = validateUser({
    username: 'alice',
    email: 'alice@example.com',
    password: 'securePassword99'
  });
  assert.strictEqual(result.isValid, true);
  assert.strictEqual(result.errors.length, 0);
});

test('validateUser should return isValid false and correct error messages for invalid inputs', () => {
  const result = validateUser({
    username: 'al',
    email: 'invalid-email',
    password: '123'
  });
  assert.strictEqual(result.isValid, false);
  assert.ok(result.errors.includes('Username must be at least 3 characters long'));
  assert.ok(result.errors.includes('Invalid email address'));
  assert.ok(result.errors.includes('Password must be at least 8 characters long and contain both letters and numbers'));
});

console.log('Tests completed.');

