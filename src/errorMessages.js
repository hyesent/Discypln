/** Convert technical/network/database errors into clear, actionable messages. */
export function getUserErrorMessage(error, context = 'general') {
  const raw = String(error?.message || error?.error_description || error || '').trim()
  const lower = raw.toLowerCase()
  const code = String(error?.code || error?.status || '').toLowerCase()

  if (!raw) return context === 'auth'
    ? 'We could not complete sign-in. Please try again.'
    : 'Something went wrong. Please try again.'

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'You appear to be offline. Check your internet connection and try again.'
  }
  if (/failed to fetch|networkerror|network request failed|fetch failed|load failed|connection (was )?lost|err_internet_disconnected|timeout|timed out/.test(lower)) {
    return 'We couldn’t reach Discypln. Check your internet connection and try again.'
  }

  if (context === 'auth') {
    if (/invalid login credentials|invalid email or password|wrong password/.test(lower)) return 'That email and password combination wasn’t recognised. Check your details and try again.'
    if (/already registered|user already exists|already been registered/.test(lower)) return 'An account with this email already exists. Try signing in instead.'
    if (/password.*(least|characters|weak)|weak password/.test(lower)) return 'Choose a stronger password with at least 6 characters.'
    if (/email.*(invalid|valid)|invalid email/.test(lower)) return 'Enter a valid email address and try again.'
    if (/rate limit|too many requests/.test(lower)) return 'Too many attempts in a short time. Please wait a little and try again.'
    if (/confirm|confirmation/.test(lower)) return 'Your account may need email confirmation. Check your inbox for the confirmation link.'
  }

  if (code === '42501' || /row-level security|permission denied|not authorized|unauthorized/.test(lower)) {
    return 'Discypln couldn’t access this information because your account doesn’t have permission. Check that you’re signed in to the correct account.'
  }
  if (code === '23505' || /duplicate key|already exists/.test(lower)) {
    return 'This item already exists. Refresh the page and try again.'
  }
  if (code === '42p01' || code === '42703' || /relation .* does not exist|column .* does not exist|schema cache|could not find the .* column/.test(lower)) {
    return 'The app’s database structure doesn’t match what this feature expects. Your information has not been intentionally deleted; please contact support or update the database setup.'
  }
  if (/jwt|token.*(expired|invalid)|session.*expired/.test(lower)) {
    return 'Your session has expired. Please sign in again.'
  }
  if (/invalid input syntax|violates.*constraint|not-null constraint|foreign key constraint/.test(lower)) {
    return 'Some information could not be saved because it doesn’t match the expected format. Review the fields and try again.'
  }

  const action = {
    auth: 'We couldn’t complete that account action. Please check your details and try again.',
    load: 'We couldn’t load this information. Check your connection and try again.',
    save: 'We couldn’t save your changes. Please try again.',
    delete: 'We couldn’t delete this item. Please try again.',
    restore: 'We couldn’t restore this item. Please try again.',
    upload: 'We couldn’t upload this file. Check the file and your connection, then try again.',
    general: 'Something went wrong. Please try again.'
  }
  return action[context] || action.general
}
