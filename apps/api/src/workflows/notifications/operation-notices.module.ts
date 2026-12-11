// Composition of the internal-notice connector above `notifications`
// (CON-01 MOD-DM-07). The commercial result source stays unwired (`null`) until
// `bookings` provides one, so the connector is a no-op.

import { Module } from '@nestjs/common';
import {
  INTERNAL_NOTICE_PROJECTOR,
  type InternalNoticeProjector,
} from '../../modules/notifications/contracts/internal-operation-notices.js';
import { NotificationsModule } from '../../modules/notifications/index.js';
import { TenantsModule } from '../../modules/tenants/index.js';
import {
  TRANSACTION_RUNNER,
  type TransactionRunner,
} from '../../platform/transactions/transaction-runner.js';
import { OperationNoticeConnector } from './operation-notice-connector.js';
import {
  PENDING_OPERATION_NOTICES,
  type PendingOperationNotices,
} from './pending-operation-notices.port.js';

@Module({
  imports: [NotificationsModule, TenantsModule],
  providers: [
    { provide: PENDING_OPERATION_NOTICES, useValue: null },
    {
      provide: OperationNoticeConnector,
      inject: [
        PENDING_OPERATION_NOTICES,
        INTERNAL_NOTICE_PROJECTOR,
        TRANSACTION_RUNNER,
      ],
      useFactory: (
        source: PendingOperationNotices | null,
        projector: InternalNoticeProjector,
        transactions: TransactionRunner,
      ) => new OperationNoticeConnector(source, projector, transactions),
    },
  ],
  exports: [OperationNoticeConnector],
})
export class OperationNoticesModule {}
