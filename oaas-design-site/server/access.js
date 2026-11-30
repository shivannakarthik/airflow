// Server-only. What a verified caller may do. Decided from the verified identity alone.
import { requireTeamRole } from "../cursor/identity.js";

/**
 * Managers may replace the document, set a comment's status and response, and edit or delete any
 * comment. They are:
 *   - an API key the app's owner or a team admin let in (how an agent revising the design calls),
 *   - on a private app, the people who can open it (the owner and whoever the owner invited),
 *   - on a team app, the team's admins. Other team members can read and comment only.
 */
export function canManage(identity) {
  if (identity.kind === "key") return true;
  if (identity.appVisibility === "private") return true;
  return !(requireTeamRole(identity, ["admin"]) instanceof Response);
}

/** A comment can be changed or deleted by whoever wrote it, and by managers. */
export function canEditComment(identity, row) {
  return row.author_sub === identity.sub || canManage(identity);
}

/** Label shown beside a comment. A key's name was chosen by its owner; it is not a person's name. */
export function getAuthorName(identity) {
  if (identity.kind === "key") return identity.name ? `API key: ${identity.name}` : "API key";
  return identity.name || identity.email || "";
}
