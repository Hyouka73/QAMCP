/**
 * Last barrier: whatever a tool answers, the password it was given does not come back.
 * A short one is hidden only as a whole word, or it would break names such as "qap_test".
 */
export function withoutPassword(text: string, password: string): string {
  const forms = [...new Set([password, JSON.stringify(password).slice(1, -1), encodeURIComponent(password)])]
    .sort((a, b) => b.length - a.length);
  return forms.reduce((safe, form) => {
    const literal = form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    const pattern = form.length >= 8 ? literal : `(?<![\\p{L}\\p{N}_-])${literal}(?![\\p{L}\\p{N}_-])`;
    return form.length < 4 ? safe : safe.replace(new RegExp(pattern, 'giu'), '[contraseña oculta]');
  }, text);
}

/** Some systems use the account name as the password. Then the name is as secret as the password. */
export const accountIsSecret = ({ username, password }: { username: string; password: string }): boolean =>
  username.trim().toLowerCase() === password.trim().toLowerCase();
