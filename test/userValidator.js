/**
 * Validates an email address.
 * @param {string} email
 * @returns {boolean}
 */
function validateEmail(email) {
  if (!email || typeof email !== 'string') return false;
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

/**
 * Validates a password (must be at least 8 characters, contain a number and a letter).
 * @param {string} password
 * @returns {boolean}
 */
function validatePassword(password) {
  if (!password || typeof password !== 'string') return false;
  if (password.length < 8) return false;
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  return hasLetter && hasNumber;
}

/**
 * Validates user registration data.
 * @param {object} user
 * @returns {{isValid: boolean, errors: string[]}}
 */
function validateUser(user) {
  const errors = [];
  if (!user || typeof user !== 'object') {
    return { isValid: false, errors: ['Invalid user object'] };
  }

  if (!user.username || typeof user.username !== 'string' || user.username.trim().length < 3) {
    errors.push('Username must be at least 3 characters long');
  }

  if (!validateEmail(user.email)) {
    errors.push('Invalid email address');
  }

  if (!validatePassword(user.password)) {
    errors.push('Password must be at least 8 characters long and contain both letters and numbers');
  }

  return {
    isValid: errors.length === 0,
    errors
  };
}

module.exports = {
  validateEmail,
  validatePassword,
  validateUser
};
