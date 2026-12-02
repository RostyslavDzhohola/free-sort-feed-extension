/** The address in a `mailto:` URL, without any `?subject=` style query. Empty for other URLs. */
export function emailFromMailto(href: string): string {
  if (!/^mailto:/i.test(href)) return "";
  const raw = href.slice("mailto:".length).split("?")[0] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** The footer message after the email button is clicked; on a failed copy it shows the address to copy by hand. */
export function emailFeedbackText(email: string, copied: boolean): string {
  return copied ? "Email copied: " + email : "Couldn't copy. Email: " + email;
}
