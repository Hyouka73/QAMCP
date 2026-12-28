import type { StorageState } from '@qap/auth';

import type { QapApplicationService } from '../application/application-service.js';

import type { FlowSource } from './flow-tool.js';

export function flowSource(service: QapApplicationService): FlowSource {
  return {
    caseById: (projectId, caseId) => service.block3.getCase(projectId, caseId),
    session(projectId, account) {
      const data = service.readProfileSession<StorageState>(projectId, account);
      return data?.profile.status === 'verified' && !data.revoked && !data.expired ? data.session ?? undefined : undefined;
    },
  };
}
