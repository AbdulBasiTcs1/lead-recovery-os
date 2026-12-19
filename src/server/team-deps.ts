import { auditRepository } from "./audit-repository";
import { clientRepository } from "./client-repository";
import { configuredUsers } from "./login";
import type { TeamDeps } from "./team-api";
import { teamInviteRepository } from "./team-invite-repository";
import { userRepository } from "./user-repository";

/** Live team dependencies for the route handlers. */
export function teamDeps(): TeamDeps {
  return {
    users: userRepository,
    invites: teamInviteRepository,
    clients: clientRepository,
    configuredUsers: configuredUsers() ?? [],
    audit: auditRepository,
  };
}
