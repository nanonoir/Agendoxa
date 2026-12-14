// Composition of the internal-notice connector above `notifications`
// (CON-01 MOD-DM-07). `bookings` provides the durable source of committed
// results that still lack their notice.

import { Module } from '@nestjs/common';
import { BookingsModule } from '../../modules/bookings/index.js';
import { PENDING_BOOKING_NOTICES } from '../../modules/bookings/contracts/pending-booking-notices.js';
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
  imports: [BookingsModule, NotificationsModule, TenantsModule],
  providers: [
    {
      provide: PENDING_OPERATION_NOTICES,
      useExisting: PENDING_BOOKING_NOTICES,
    },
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
