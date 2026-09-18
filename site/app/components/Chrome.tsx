/**
 * The bar across the top: the mark on the left, the account on the right.
 *
 * On every page, so wherever someone lands they can get home and get to
 * their reports. Nothing else lives up here — the old page held that line
 * deliberately and it is worth keeping.
 *
 * The mark is a wordmark in the site's own font, standing in until the real
 * logo arrives. It is one element and one CSS rule, so swapping it for an
 * <Image> later touches only this file.
 */
import { AccountLink } from "./AccountLink";

export function Chrome() {
  return (
    <header className="chrome">
      <a className="mark" href="/" aria-label="Inspect My Lease — home">
        <span className="mark-word">Inspect</span>
        <span className="mark-word mark-strong">My Lease</span>
      </a>
      <AccountLink />
    </header>
  );
}
