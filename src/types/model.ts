import { UUID } from "crypto";
import { Optional } from "sequelize";
import type { AccountTier, OrganizationTier, UserTier } from "../utils/accountTiers";

export type OrganizationStatus =
  | "pending"
  | "active"
  | "inactive"
  | "suspended";

export interface OrganizationModelAttributes {
  id: string;
  name: string;
  email: string;
  ownerName: string;
  ownerPhone: string;
  ownerEmail: string;
  contactPhone: string;
  tinNumber: string;

  password: string;
  status: OrganizationStatus;
  categoryId?: string;
  accountTier?: OrganizationTier;
  npoRequestedAt?: Date | null;
  npoRequestNote?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type OrganizationCreationAttributes = Optional<
  OrganizationModelAttributes,
  "id" | "createdAt" | "updatedAt" | "status"
>;

export interface UserModelAttributes {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  isVerified: boolean;
  approvalStatus: boolean;
  otp: string | null; // Nullable in model, as cleared after verification
  otpExpires: Date | null; // Nullable in model, as cleared after verification
  transactionPin: string | null; // Hashed 4-digit PIN for transactions
  hasPinSet: boolean; // Whether user has set up their PIN
  pinAttempts: number; // Number of failed PIN attempts
  pinLockedUntil: Date | null; // Temporary lockout timestamp
  isOnline?: boolean; // Online status
  lastSeen?: Date; // Last seen timestamp
  pinResetOtp: string | null; // OTP for PIN reset
  pinResetOtpExpires: Date | null; // PIN reset OTP expiration
  fcmToken?: string | null; // Firebase Cloud Messaging token
  googleId?: string | null; // Linked Google account, if any
  accountTier?: UserTier; // QC account type (see utils/accountTiers.ts)
  createdAt?: Date;
  updatedAt?: Date;
}

export type UserCreationAttributes = Optional<
  UserModelAttributes,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "isVerified"
  | "approvalStatus"
  | "transactionPin"
  | "hasPinSet"
  | "pinAttempts"
  | "pinLockedUntil"
  | "pinResetOtp"
  | "pinResetOtpExpires"
> & {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  // Must be given: a code to confirm the email, or null when it is already confirmed
  otp: string | null;
  otpExpires: Date | null;
};

export interface ProfileModelAttributes {
  id: string;
  type: "individual" | "organization";
  userId?: string;
  organizationId?: string;
  instagram?: string;
  facebook?: string;
  twitter?: string;
  linkedin?: string;
  province?: string;
  district?: string;
  sector?: string;
  cell?: string;
  logo?: string;
  operationalDocument?: string;
  tinNumber?: string;
  profileImage?: string;
  statusMessage?: string;
  qrCode: string;
  showPhoneOnWelcome: boolean;
  showProfileImageOnWelcome: boolean;
  showStatusMessageOnWelcome: boolean;
  showProfileTypeOnWelcome: boolean;
  showLocationOnWelcome: boolean;
  showTinOnWelcome: boolean;
  showLogoOnWelcome: boolean;
  showCategoryOnWelcome: boolean;
  showSocialLinksOnWelcome: boolean;
  showGalleryOnWelcome: boolean;
  showOrgStatsOnWelcome: boolean;
  showActionsOnWelcome: boolean;
  showSendMoneyOnWelcome: boolean;
  showContactFormOnWelcome: boolean;
  showOtherInfoOnWelcome: boolean;
  showFriendRequestOnWelcome: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ProfileCreationAttributes = Optional<
  ProfileModelAttributes,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "showPhoneOnWelcome"
  | "showProfileImageOnWelcome"
  | "showStatusMessageOnWelcome"
  | "showProfileTypeOnWelcome"
  | "showLocationOnWelcome"
  | "showTinOnWelcome"
  | "showLogoOnWelcome"
  | "showCategoryOnWelcome"
  | "showSocialLinksOnWelcome"
  | "showGalleryOnWelcome"
  | "showOrgStatsOnWelcome"
  | "showActionsOnWelcome"
  | "showSendMoneyOnWelcome"
  | "showContactFormOnWelcome"
  | "showOtherInfoOnWelcome"
  | "showFriendRequestOnWelcome"
> & {
  type: "individual" | "organization";
  qrCode: string;
};

export interface GalleryItemModelAttributes {
  id: string;
  userId?: string;
  organizationId?: string;
  imageUrl: string;
  caption?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export type GalleryItemCreationAttributes = Omit<
  GalleryItemModelAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface OutsideMessageModelAttributes {
  id: string;
  receiverId: string;
  senderName: string;
  senderContact: string;
  message: string;
  status: "unread" | "read";
  readAt?: Date | null;
  source?: string;
  meta?: any;
  createdAt?: Date;
  updatedAt?: Date;
}

export type OutsideMessageCreationAttributes = Omit<
  OutsideMessageModelAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface WalletModelAttributes {
  id: string;
  userId: string;
  balance: number;
  heldBalance: number;
  currency: string;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TransactionModelAttributes {
  id: string;
  transactionId: string;
  senderId: string;
  receiverId: string;
  amount: number;
  fee: number;
  totalAmount: number;
  currency: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  type: "transfer" | "deposit" | "withdrawal";
  description?: string;
  metadata?: any;
  processedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface AuthenticatedUser extends UserModelAttributes {}

export interface ChatAttributes {
  id: string;
  isGroup: boolean;
  groupId?: string;
  type?: string;
  securityMode?: "legacy" | "secure_dm_v1" | "secure_group_v1" | "support_plain";
  protocolVersion?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type ChatCreationAttributes = Omit<
  ChatAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface ChatMessageAttributes {
  id: string;
  chatId: string;
  senderId: string;
  content: string;
  messageType:
    | "text"
    | "image"
    | "file"
    | "money"
    | "escrow"
    | "audio"
    | "video"
    | "document";
  replyToMessageId?: string;
  transactionId?: string;
  isEncrypted: boolean;
  encryptionIv?: string;
  status: "sent" | "delivered" | "read";
  deliveredAt?: Date;
  readAt?: Date;
  // Media fields
  mediaUrl?: string;
  mediaType?: string;
  fileSize?: number;
  thumbnailUrl?: string;
  fileName?: string;
  mimeType?: string;
  duration?: number;
  // @mention data
  mentions?: Array<{ userId: string; username: string }>;
  // Set when the sender deletes the message; the row survives as a tombstone
  deletedAt?: Date | null;
  deletedBy?: string | null;
  // Set the first time the sender edits the text
  editedAt?: Date | null;
  // Set while the message is pinned to the top of the conversation
  pinnedAt?: Date | null;
  pinnedBy?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type ChatMessageCreationAttributes = Omit<
  ChatMessageAttributes,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "deletedAt"
  | "deletedBy"
  | "editedAt"
  | "pinnedAt"
  | "pinnedBy"
>;

export interface ChatParticipantAttributes {
  id: string;
  chatId: string;
  userId: string;
  joinedAt: Date;
  lastReadAt?: Date;
}
export type ChatParticipantCreationAttributes = Omit<
  ChatParticipantAttributes,
  "id"
>;

export interface ContactAttributes {
  id: string;
  userAId: string;
  userBId: string;
  status: "active" | "blocked";
  userAIsFavorite: boolean;
  userBIsFavorite: boolean;
  userATags: string[];
  userBTags: string[];
  createdAt?: Date;
}
export type ContactCreationAttributes = Optional<
  ContactAttributes,
  | "id"
  | "createdAt"
  | "userAIsFavorite"
  | "userBIsFavorite"
  | "userATags"
  | "userBTags"
>;

export interface ContactInvitationAttributes {
  id: string;
  inviterId: string;
  inviteeId: string;
  status: "pending" | "accepted" | "declined" | "expired";
  invitationToken: string;
  invitedAt: Date;
  respondedAt?: Date;
  expiresAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
  // Association properties
  inviter?: UserModelAttributes;
  invitee?: UserModelAttributes;
}
export type ContactInvitationCreationAttributes = Omit<
  ContactInvitationAttributes,
  "id" | "inviter" | "invitee" | "createdAt" | "updatedAt"
>;

export interface ExternalAccountAttributes {
  id: string;
  userId?: string;
  organizationId?: string;
  provider: "mtn_momo" | "airtel_money" | "visa" | "mastercard" | "bank";
  accountNumber: string;
  providerRef?: string;
  label?: string;
  isDefault: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type ExternalAccountCreationAttributes = Omit<
  ExternalAccountAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface GroupAttributes {
  id: string;
  name: string;
  description?: string;
  picture?: string;
  ownerId: string;
  adminId?: string;
  qrCode?: string;
  accessLink?: string;
  accessToken?: string;
  isPrivate: boolean;
  privacyType: "private" | "public" | "require_approval";
  maxMembers?: number;
  memberCount?: number;
  hasFundraising: boolean;
  fundraisingTarget?: number;
  fundraisingCurrentAmount: number;
  sharedWalletId?: string;
  expirationDate?: Date;
  expirationType:
    | "custom_date"
    | "target_reached"
    | "deadline_reached"
    | "never";
  hasAdditionalInfo: boolean;
  additionalInfoPrompt?: string;
  profilePictureUrl?: string;
  profilePicturePublicId?: string;
  walletId?: string;
  lifeTime?: number;
  createdAt?: Date;
  updatedAt?: Date;
}
export type GroupCreationAttributes = Omit<
  GroupAttributes,
  "id" | "createdAt" | "updatedAt" | "memberCount" | "fundraisingCurrentAmount"
>;

export interface GroupMemberAttributes {
  id: string;
  groupId: string;
  userId: string;
  role: "owner" | "admin" | "member";
  status: "pending" | "active" | "left" | "removed" | "rejected";
  invitedBy?: string;
  joinedAt?: Date;
  invitedAt?: Date;
  respondedAt?: Date;
  invitationMessage?: string;
  additionalInfo?: string;
  autoApproved: boolean;
  approvedBy?: string;
  rejectedBy?: string;
  rejectedAt?: Date;
  rejectionReason?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
export type GroupMemberCreationAttributes = Omit<
  GroupMemberAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface NotificationAttributes {
  id: string;
  userId: string;
  type: string;
  data: object;
  isRead: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type NotificationCreationAttributes = Omit<
  NotificationAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface PushSubscriptionAttributes {
  id: string;
  userId: string;
  endpoint: string;
  subscription: {
    endpoint: string;
    expirationTime?: number | null;
    keys: {
      p256dh: string;
      auth: string;
    };
    preferences?: {
      soundEnabled?: boolean;
      vibrationEnabled?: boolean;
    };
  };
  userAgent?: string | null;
  isActive: boolean;
  lastSeenAt?: Date | null;
  lastSuccessfulAt?: Date | null;
  lastFailureAt?: Date | null;
  lastFailureReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type PushSubscriptionCreationAttributes = Optional<
  PushSubscriptionAttributes,
  | "id"
  | "userAgent"
  | "isActive"
  | "lastSeenAt"
  | "lastSuccessfulAt"
  | "lastFailureAt"
  | "lastFailureReason"
  | "createdAt"
  | "updatedAt"
>;

export interface DeviceSessionAttributes {
  id: string;
  userId?: string | null;
  organizationId?: string | null;
  accountType: "user" | "organization";
  refreshTokenHash: string;
  userAgent?: string | null;
  ipAddress?: string | null;
  isActive: boolean;
  lastUsedAt?: Date | null;
  revokedAt?: Date | null;
  expiresAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}
export type DeviceSessionCreationAttributes = Optional<
  DeviceSessionAttributes,
  | "id"
  | "userId"
  | "organizationId"
  | "userAgent"
  | "ipAddress"
  | "isActive"
  | "lastUsedAt"
  | "revokedAt"
  | "createdAt"
  | "updatedAt"
>;

export interface UserDeviceAttributes {
  id: string;
  userId: string;
  deviceId: string;
  deviceName?: string | null;
  platform?: string | null;
  appVersion?: string | null;
  isActive: boolean;
  lastSeenAt?: Date | null;
  revokedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type UserDeviceCreationAttributes = Optional<
  UserDeviceAttributes,
  | "id"
  | "deviceName"
  | "platform"
  | "appVersion"
  | "isActive"
  | "lastSeenAt"
  | "revokedAt"
  | "createdAt"
  | "updatedAt"
>;

export interface DeviceKeyBundleAttributes {
  id: string;
  userDeviceId: string;
  algorithm: string;
  identityPublicKey: Record<string, any>;
  signedPreKeyId: number;
  signedPreKeyPublic: Record<string, any>;
  signedPreKeySignature: string;
  registrationId: number;
  uploadedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type DeviceKeyBundleCreationAttributes = Optional<
  DeviceKeyBundleAttributes,
  "id" | "uploadedAt" | "createdAt" | "updatedAt"
>;

export interface DeviceOneTimePreKeyAttributes {
  id: string;
  userDeviceId: string;
  preKeyId: number;
  publicKey: Record<string, any>;
  usedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type DeviceOneTimePreKeyCreationAttributes = Optional<
  DeviceOneTimePreKeyAttributes,
  "id" | "usedAt" | "createdAt" | "updatedAt"
>;

export interface ChatMessageRecipientPayloadAttributes {
  id: string;
  chatMessageId: string;
  recipientUserId: string;
  recipientDeviceId: string;
  senderDeviceId: string;
  encryptedEnvelope: Record<string, any>;
  deliveredAt?: Date | null;
  readAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ChatMessageRecipientPayloadCreationAttributes = Optional<
  ChatMessageRecipientPayloadAttributes,
  "id" | "deliveredAt" | "readAt" | "createdAt" | "updatedAt"
>;

export interface OrganizationCategoryAttributes {
  id: string;
  name: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
export type OrganizationCategoryCreationAttributes = Omit<
  OrganizationCategoryAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface PaymentAttributes {
  id: string;
  userId?: string;
  organizationId?: string;
  linkId: string;
  url: string;
  amount: number;
  description?: string;
  expiresAt?: Date;
  isActive: boolean;
  usageCount: number;
  maxUsage: number;
  createdAt?: Date;
  updatedAt?: Date;
}
export type PaymentCreationAttributes = Omit<
  PaymentAttributes,
  "id" | "usageCount" | "createdAt" | "updatedAt"
>;

export interface PermissionAttributes {
  id: string;
  name: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
export type PermissionCreationAttributes = Omit<
  PermissionAttributes,
  "id" | "createdAt" | "updatedAt"
>;
export interface RoleAttributes {
  id: string;
  name: string;
  description?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
export type RoleCreationAttributes = Omit<
  RoleAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface RolePermissionAttributes {
  id: string;
  roleId: string;
  permissionId: string;
}
export type RolePermissionCreationAttributes = Omit<
  RolePermissionAttributes,
  "id"
>;
export interface TransactionAttributes {
  id: string;
  referenceId: string;
  senderWalletId: string;
  receiverWalletId: string;
  amount: number;
  fee: number;
  totalAmount: number;
  currency: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  type: "transfer" | "payment" | "donation" | "vote" | "topup" | "withdrawal";
  externalSenderName?: string;
  externalSenderContact?: string;
  externalSenderProvider?:
    | "mtn_momo"
    | "airtel_money"
    | "bank"
    | "visa"
    | "mastercard"
    | "paypal"
    | "other";
  externalSenderReference?: string;
  categoryId?: string;
  spendConstraintType?: "none" | "category" | "recipient";
  constraintCategoryId?: string;
  constraintRecipientWalletId?: string;
  description?: string;
  hasAccount?: boolean;
  senderNames?: string;
  // Action-related fields (optional for backward compatibility)
  actionPurchaseId?: string;
  actionId?: string;
  subActionId?: string;
  scheduledTransferId?: string | null;
  batchId?: string | null;
  escrowId?: string | null;
  sharedWalletWithdrawalId?: string | null;
  billShareId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type TransactionCreationAttributes = Omit<
  TransactionAttributes,
  "id" | "createdAt" | "updatedAt" | "fee"
>;

export interface ScheduledTransferRecurrenceRule {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  endDate?: string;
  maxOccurrences?: number;
}

export interface ScheduledTransferAttributes {
  id: string;
  createdByUserId: string;
  senderUserId?: string | null;
  senderOrganizationId?: string | null;
  senderSubActionId?: string | null;
  receiverUserId?: string | null;
  receiverOrganizationId?: string | null;
  receiverWalletId?: string | null;
  amount: number;
  fee: number;
  currency: string;
  type: "transfer" | "payment" | "donation" | "vote" | "topup" | "withdrawal";
  description?: string | null;
  categoryId?: string | null;
  applyConstraints: boolean;
  scheduledFor: Date;
  timezone: string;
  recurrenceRule: ScheduledTransferRecurrenceRule | null;
  occurrenceCount: number;
  status:
    | "scheduled"
    | "held"
    | "executing"
    | "completed"
    | "failed"
    | "cancelled"
    | "paused";
  heldAmount?: number | null;
  heldAt?: Date | null;
  idempotencyKey: string;
  lastExecutedTransactionId?: string | null;
  consecutiveFailureCount: number;
  lastFailureReason?: string | null;
  pinVerifiedAt?: Date | null;
  scheduledBatchId?: string | null;
  chatMessageId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ScheduledTransferCreationAttributes = Optional<
  ScheduledTransferAttributes,
  | "id"
  | "fee"
  | "currency"
  | "type"
  | "description"
  | "categoryId"
  | "applyConstraints"
  | "occurrenceCount"
  | "status"
  | "heldAmount"
  | "heldAt"
  | "lastExecutedTransactionId"
  | "consecutiveFailureCount"
  | "lastFailureReason"
  | "pinVerifiedAt"
  | "scheduledBatchId"
  | "chatMessageId"
  | "createdAt"
  | "updatedAt"
>;

export interface EscrowAttributes {
  id: string;
  chatId?: string | null;
  payerWalletId: string;
  payeeWalletId: string;
  payerUserId: string;
  payeeUserId: string;
  amount: number;
  currency: string;
  description?: string | null;
  status: "held" | "released" | "refunded" | "disputed" | "cancelled" | "expired" | "settled";
  releaseMode: "manual" | "auto_timeout";
  autoReleaseAt?: Date | null;
  fundedAt: Date;
  fulfilledAt?: Date | null;
  releasedAt?: Date | null;
  refundedAt?: Date | null;
  releaseTransactionId?: string | null;
  disputeRaisedBy?: string | null;
  disputeReason?: string | null;
  disputeRaisedAt?: Date | null;
  disputeResponse?: string | null;
  disputeRespondedBy?: string | null;
  disputeRespondedAt?: Date | null;
  resolvedByAdminId?: string | null;
  resolutionNote?: string | null;
  resolvedAt?: Date | null;
  proposedByUserId?: string | null;
  proposedPayeeAmount?: number | null;
  proposedPayerAmount?: number | null;
  proposedNote?: string | null;
  proposedAt?: Date | null;
  settledAt?: Date | null;
  settlementTransactionId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type EscrowCreationAttributes = Optional<
  EscrowAttributes,
  | "id"
  | "chatId"
  | "currency"
  | "description"
  | "status"
  | "releaseMode"
  | "autoReleaseAt"
  | "fulfilledAt"
  | "releasedAt"
  | "refundedAt"
  | "releaseTransactionId"
  | "disputeRaisedBy"
  | "disputeReason"
  | "disputeRaisedAt"
  | "disputeResponse"
  | "disputeRespondedBy"
  | "disputeRespondedAt"
  | "resolvedByAdminId"
  | "resolutionNote"
  | "resolvedAt"
  | "proposedByUserId"
  | "proposedPayeeAmount"
  | "proposedPayerAmount"
  | "proposedNote"
  | "proposedAt"
  | "settledAt"
  | "settlementTransactionId"
  | "createdAt"
  | "updatedAt"
>;

export interface SharedWalletAttributes {
  id: string;
  name: string;
  withdrawalPolicy: "free" | "approval";
  createdByUserId: string;
  groupId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletCreationAttributes = Optional<
  SharedWalletAttributes,
  "id" | "groupId" | "createdAt" | "updatedAt"
>;

export interface SharedWalletMemberAttributes {
  id: string;
  sharedWalletId: string;
  userId: string;
  role: "owner" | "admin" | "member";
  status: "pending" | "active" | "left" | "removed";
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletMemberCreationAttributes = Optional<
  SharedWalletMemberAttributes,
  "id" | "status" | "createdAt" | "updatedAt"
>;

export interface SharedWalletWithdrawalAttributes {
  id: string;
  sharedWalletId: string;
  walletId: string;
  requestedByUserId: string;
  amount: number;
  currency: string;
  note?: string | null;
  status: "pending" | "approved" | "declined" | "cancelled";
  requiredApprovals: number;
  approveCount: number;
  declineCount: number;
  chatMessageId?: string | null;
  transactionId?: string | null;
  decidedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletWithdrawalCreationAttributes = Optional<
  SharedWalletWithdrawalAttributes,
  | "id"
  | "currency"
  | "note"
  | "status"
  | "approveCount"
  | "declineCount"
  | "chatMessageId"
  | "transactionId"
  | "decidedAt"
  | "createdAt"
  | "updatedAt"
>;

export interface SharedWalletWithdrawalVoteAttributes {
  id: string;
  withdrawalId: string;
  userId: string;
  decision: "approve" | "decline";
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletWithdrawalVoteCreationAttributes = Optional<
  SharedWalletWithdrawalVoteAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface SharedWalletPolicyChangeAttributes {
  id: string;
  sharedWalletId: string;
  proposedByUserId: string;
  targetPolicy: "free" | "approval";
  status: "pending" | "approved" | "declined" | "cancelled";
  requiredApprovals: number;
  approveCount: number;
  declineCount: number;
  decidedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletPolicyChangeCreationAttributes = Optional<
  SharedWalletPolicyChangeAttributes,
  | "id"
  | "status"
  | "approveCount"
  | "declineCount"
  | "decidedAt"
  | "createdAt"
  | "updatedAt"
>;

export interface SharedWalletPolicyChangeVoteAttributes {
  id: string;
  policyChangeId: string;
  userId: string;
  decision: "approve" | "decline";
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedWalletPolicyChangeVoteCreationAttributes = Optional<
  SharedWalletPolicyChangeVoteAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface BillAttributes {
  id: string;
  organizerId: string;
  recipientUserId?: string | null;
  recipientOrganizationId?: string | null;
  totalAmount: number;
  currency: string;
  title: string;
  note?: string | null;
  status: "open" | "completed" | "cancelled";
  completedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type BillCreationAttributes = Optional<
  BillAttributes,
  | "id"
  | "recipientUserId"
  | "recipientOrganizationId"
  | "currency"
  | "note"
  | "status"
  | "completedAt"
  | "createdAt"
  | "updatedAt"
>;

export type BillShareStatus =
  | "pending"
  | "paid"
  | "covered"
  | "declined"
  | "closed"
  | "cancelled";

export interface BillShareAttributes {
  id: string;
  billId: string;
  payerId: string;
  amount: number;
  status: BillShareStatus;
  paidByUserId?: string | null;
  transactionId?: string | null;
  declineNote?: string | null;
  lastRemindedAt?: Date | null;
  settledAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type BillShareCreationAttributes = Optional<
  BillShareAttributes,
  | "id"
  | "status"
  | "paidByUserId"
  | "transactionId"
  | "declineNote"
  | "lastRemindedAt"
  | "settledAt"
  | "createdAt"
  | "updatedAt"
>;

export interface ScheduledTransferBatchFailureEntry {
  receiverUserId?: string | null;
  receiverOrganizationId?: string | null;
  receiverWalletId?: string | null;
  amount: number;
  reason: string;
}

export interface ScheduledTransferBatchAttributes {
  id: string;
  createdByUserId: string;
  senderUserId?: string | null;
  senderOrganizationId?: string | null;
  senderSubActionId?: string | null;
  currency: string;
  type: "transfer" | "payment" | "donation" | "vote" | "topup" | "withdrawal";
  description?: string | null;
  categoryId?: string | null;
  applyConstraints: boolean;
  recipientCount: number;
  totalRequestedAmount: number;
  successCount: number;
  failureCount: number;
  status: "completed" | "partial" | "failed";
  failures?: ScheduledTransferBatchFailureEntry[] | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ScheduledTransferBatchCreationAttributes = Optional<
  ScheduledTransferBatchAttributes,
  | "id"
  | "currency"
  | "type"
  | "description"
  | "categoryId"
  | "applyConstraints"
  | "successCount"
  | "failureCount"
  | "status"
  | "failures"
  | "createdAt"
  | "updatedAt"
>;

export interface TransferBatchFailureEntry {
  receiverUserId?: string | null;
  receiverOrganizationId?: string | null;
  receiverWalletId?: string | null;
  amount: number;
  reason: string;
}

export interface TransferBatchAttributes {
  id: string;
  createdByUserId: string;
  senderUserId?: string | null;
  senderOrganizationId?: string | null;
  senderSubActionId?: string | null;
  currency: string;
  type: "transfer" | "payment" | "donation" | "vote" | "topup" | "withdrawal";
  description?: string | null;
  categoryId?: string | null;
  applyConstraints: boolean;
  idempotencyKey?: string | null;
  recipientCount: number;
  totalRequestedAmount: number;
  totalSentAmount: number;
  totalFailedAmount: number;
  successCount: number;
  failureCount: number;
  status: "completed" | "partial" | "failed";
  failures?: TransferBatchFailureEntry[] | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type TransferBatchCreationAttributes = Optional<
  TransferBatchAttributes,
  | "id"
  | "currency"
  | "type"
  | "description"
  | "categoryId"
  | "applyConstraints"
  | "idempotencyKey"
  | "totalSentAmount"
  | "totalFailedAmount"
  | "successCount"
  | "failureCount"
  | "status"
  | "failures"
  | "createdAt"
  | "updatedAt"
>;

export interface CategoryAttributes {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type CategoryCreationAttributes = Omit<
  CategoryAttributes,
  "id" | "createdAt" | "updatedAt"
>;

// Keep old interfaces for backward compatibility during migration
export interface TransactionCategoryAttributes {
  id: string;
  name: string;
  description?: string;
  isRestricted: boolean;
  requiresOrgCategoryId?: string;
  createdAt?: Date;
  updatedAt?: Date;
}
export type TransactionCategoryCreationAttributes = Omit<
  TransactionCategoryAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface UserRoleAttributes {
  id: string;
  userId: string;
  roleId: string;
}
export type UserRoleCreationAttributes = Omit<UserRoleAttributes, "id">;

export interface VerificationTokenAttributes {
  id: string;
  userId: string;
  type: "password_reset" | "email_verification" | "phone_verification";
  token: string;
  expiresAt: Date;
  createdAt?: Date;
}
export type VerificationTokenCreationAttributes = Omit<
  VerificationTokenAttributes,
  "id" | "createdAt"
>;

export interface WalletAttributes {
  id: string;
  userId?: string;
  organizationId?: string;
  groupId?: string;
  subActionId?: string;
  publicContributionId?: string;
  sharedWalletId?: string;
  balance: number;
  heldBalance: number;
  currency: string;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type WalletCreationAttributes = Omit<
  WalletAttributes,
  "id" | "currency" | "isActive" | "createdAt" | "updatedAt" | "heldBalance"
> & {
  balance?: number;
  heldBalance?: number;
};

export interface WalletRestrictionAttributes {
  id: string;
  walletId: string;
  categoryId: string;
  amount: number;
  createdAt?: Date;
  updatedAt?: Date;
}
export type WalletRestrictionCreationAttributes = Omit<
  WalletRestrictionAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface WalletIncomingRuleAttributes {
  id: string;
  walletId: string;
  senderWalletId: string;
  categoryId: string;
  cap: number | null;
  restrictedTotal: number;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}
export type WalletIncomingRuleCreationAttributes = Omit<
  WalletIncomingRuleAttributes,
  "id" | "restrictedTotal" | "isActive" | "createdAt" | "updatedAt"
> &
  Partial<Pick<WalletIncomingRuleAttributes, "restrictedTotal" | "isActive">>;

export type WalletItemType =
  | "voucher"
  | "pass"
  | "saved_action"
  | "custom_card"
  | "transferred_item"
  | "action_purchase_ref";

export type WalletItemStatus = "active" | "used" | "expired" | "archived";

export interface WalletItemAttributes {
  id: string;
  walletId: string;
  itemType: WalletItemType;
  referenceId?: string | null;
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  metadata: any;
  status: WalletItemStatus;
  isPinned: boolean;
  expiresAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}
export type WalletItemCreationAttributes = Omit<
  WalletItemAttributes,
  "id" | "status" | "isPinned" | "metadata" | "createdAt" | "updatedAt"
> & {
  status?: WalletItemStatus;
  isPinned?: boolean;
  metadata?: any;
};

// Action-related types
export interface ActionModelAttributes {
  id: string;
  organizationId: string;
  type:
    | "ticket"
    | "transport"
    | "service"
    | "subscription"
    | "payment"
    | "donation"
    | "vote"
    | "booking"
    | "license"
    | "membership"
    | "rental"
    | "group";
  name: string;
  slug: string;
  displayLayout: "mosaic" | "list" | "icons" | "card";
  coverImage: string | null;
  shortDescription: string | null;
  description: string | null;
  currency: string;
  taxProfileId: string | null;
  pricing: any; // JSON
  availability: any; // JSON
  visibility: any; // JSON
  buyerFields: any; // JSON
  fulfillment: any; // JSON
  policy: any; // JSON
  webhooks: any; // JSON
  customFields: any; // JSON
  metadata: any; // JSON: type-specific modal metadata (vote/ticket/booking fields)
  status: "draft" | "published" | "archived" | "suspended";
  dedicatedQrCode: string | null;
  dedicatedQrCodeData: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ActionCreationAttributes = Omit<
  ActionModelAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface SubActionModelAttributes {
  id: string;
  actionId: string;
  name: string;
  description: string | null;
  price: number;
  stock: number | null;
  stockReserved: number;
  variants: any; // JSON
  metadata: any; // JSON
  isActive: boolean;
  sortOrder: number;
  coverImage: string | null;
  images: string[];
  dedicatedQrCodeData: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SubActionCreationAttributes = Omit<
  SubActionModelAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface ActionPurchaseModelAttributes {
  id: string;
  actionId: string;
  subActionId: string | null;
  buyerId: string;
  organizationId: string;
  transactionId: string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  currency: string;
  buyerData: any; // JSON
  status: "pending" | "completed" | "cancelled" | "refunded";
  qrObjectId: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type ActionPurchaseCreationAttributes = Omit<
  ActionPurchaseModelAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface QRObjectModelAttributes {
  id: string;
  buyerId: string;
  actionId: string;
  actionPurchaseId: string;
  subActionId: string | null;
  type:
    | "eticket"
    | "badge"
    | "license"
    | "membership"
    | "booking"
    | "transport"
    | "subscription";
  metadata: any; // JSON
  status: "valid" | "used" | "expired" | "revoked";
  issuedAt: Date;
  validUntil: Date | null;
  usedAt: Date | null;
  qrCodeData: string;
  coverImage: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type QRObjectCreationAttributes = Omit<
  QRObjectModelAttributes,
  "id" | "createdAt" | "updatedAt" | "issuedAt"
>;

export interface AuditLogModelAttributes {
  id: string;
  userId: string | null;
  organizationId: string | null;
  action: string;
  method: string;
  endpoint: string;
  statusCode: number;
  ipAddress: string | null;
  userAgent: string | null;
  requestBody: Record<string, any> | null;
  responseBody: Record<string, any> | null;
  metadata: Record<string, any> | null;
  duration: number | null;
  level: "info" | "warning" | "error" | "critical";
  createdAt?: Date;
  updatedAt?: Date;
}


export interface AuditLogCreationAttributes extends Optional<
  AuditLogModelAttributes,
  | "id"
  | "createdAt"
  | "updatedAt"
  | "userId"
  | "organizationId"
  | "ipAddress"
  | "userAgent"
  | "requestBody"
  | "responseBody"
  | "metadata"
  | "duration"
> {}

export interface PaymentRequestAttributes {
  id: string;
  senderId: string;
  recipientId: string;
  amount: number;
  currency: string;
  note: string | null;
  status: "pending" | "paid" | "declined" | "cancelled" | "expired";
  allowEditAmount: boolean;
  transactionId?: string | null;
  lastRemindedAt?: Date | null;
  expiryWarningSentAt?: Date | null;
  groupId?: string | null;
  thankedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PaymentRequestCreationAttributes = Optional<
  PaymentRequestAttributes,
  "id" | "status" | "currency" | "allowEditAmount" | "note" | "transactionId" | "lastRemindedAt" | "expiryWarningSentAt" | "groupId" | "thankedAt" | "createdAt" | "updatedAt"
>;

export interface PublicContributionAttributes {
  id: string;
  createdBy: string;
  walletId?: string | null;
  title: string;
  note?: string | null;
  goalAmount?: number | null;
  type: "fixed" | "flexible";
  amountPerMember?: number | null;
  minimumAmount?: number | null;
  deadline?: Date | null;
  disbursementPolicy: "hold" | "auto";
  status: "active" | "completed" | "closed" | "expired";
  visibilityMode: "all" | "creator_only";
  currency: string;
  collectedAmount: number;
  contributorCount: number;
  linkedGroupId?: string | null;
  allowContributorJoin?: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PublicContributionCreationAttributes = Optional<
  PublicContributionAttributes,
  | "id"
  | "walletId"
  | "note"
  | "goalAmount"
  | "amountPerMember"
  | "minimumAmount"
  | "deadline"
  | "status"
  | "visibilityMode"
  | "disbursementPolicy"
  | "currency"
  | "collectedAmount"
  | "contributorCount"
  | "linkedGroupId"
  | "allowContributorJoin"
  | "createdAt"
  | "updatedAt"
>;

export interface PublicContributionPaymentAttributes {
  id: string;
  contributionId: string;
  payerId: string;
  amount: number;
  transactionId?: string | null;
  currency: string;
  isAnonymous: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PublicContributionPaymentCreationAttributes = Optional<
  PublicContributionPaymentAttributes,
  "id" | "transactionId" | "currency" | "isAnonymous" | "createdAt" | "updatedAt"
>;

export interface SharedNoteAttributes {
  id: string;
  chatId: string;
  groupId?: string | null;
  createdBy: string;
  title: string;
  content: string;
  version: number;
  lastEditedBy?: string | null;
  lastEditedAt?: Date | null;
  messageId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type SharedNoteCreationAttributes = Optional<
  SharedNoteAttributes,
  | "id"
  | "groupId"
  | "content"
  | "version"
  | "lastEditedBy"
  | "lastEditedAt"
  | "messageId"
  | "createdAt"
  | "updatedAt"
>;

/** One freehand stroke on a whiteboard - drawn in a fixed 800x500 logical space
 *  so it renders identically regardless of the drawer's screen size. */
export interface WhiteboardStroke {
  id: string;
  authorId: string;
  points: number[];
  color: string;
  width: number;
  erase?: boolean;
}

export interface WhiteboardAttributes {
  id: string;
  chatId: string;
  groupId?: string | null;
  createdBy: string;
  strokes: WhiteboardStroke[];
  version: number;
  lastEditedBy?: string | null;
  lastEditedAt?: Date | null;
  messageId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type WhiteboardCreationAttributes = Optional<
  WhiteboardAttributes,
  | "id"
  | "groupId"
  | "strokes"
  | "version"
  | "lastEditedBy"
  | "lastEditedAt"
  | "messageId"
  | "createdAt"
  | "updatedAt"
>;

export interface PollOption {
  id: string;
  text: string;
}

export interface PollAttributes {
  id: string;
  chatId: string;
  groupId?: string | null;
  createdBy: string;
  question: string;
  options: PollOption[];
  allowMultiple: boolean;
  isAnonymous: boolean;
  closesAt?: Date | null;
  status: "open" | "closed";
  messageId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PollCreationAttributes = Optional<
  PollAttributes,
  | "id"
  | "groupId"
  | "allowMultiple"
  | "isAnonymous"
  | "closesAt"
  | "status"
  | "messageId"
  | "createdAt"
  | "updatedAt"
>;

export interface PollVoteAttributes {
  id: string;
  pollId: string;
  userId: string;
  optionId: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PollVoteCreationAttributes = Optional<
  PollVoteAttributes,
  "id" | "createdAt" | "updatedAt"
>;

export interface GroupContributionAttributes {
  id: string;
  groupId: string;
  createdBy: string;
  title: string;
  note?: string | null;
  goalAmount?: number | null;
  type: "fixed" | "flexible";
  amountPerMember?: number | null;
  minimumAmount?: number | null;
  deadline?: Date | null;
  disbursementPolicy: "hold" | "auto";
  disbursementRecipientId?: string | null;
  status: "active" | "completed" | "closed" | "expired";
  visibilityMode: "all" | "admin_only";
  currency: string;
  collectedAmount: number;
  contributorCount: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export type GroupContributionCreationAttributes = Optional<
  GroupContributionAttributes,
  | "id"
  | "note"
  | "goalAmount"
  | "amountPerMember"
  | "minimumAmount"
  | "deadline"
  | "status"
  | "visibilityMode"
  | "disbursementPolicy"
  | "disbursementRecipientId"
  | "currency"
  | "collectedAmount"
  | "contributorCount"
  | "createdAt"
  | "updatedAt"
>;

export interface GroupContributionPaymentAttributes {
  id: string;
  contributionId: string;
  payerId: string;
  amount: number;
  transactionId?: string | null;
  currency: string;
  isAnonymous: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export type GroupContributionPaymentCreationAttributes = Optional<
  GroupContributionPaymentAttributes,
  "id" | "transactionId" | "currency" | "isAnonymous" | "createdAt" | "updatedAt"
>;

export type AccountSubscriptionStatus = "active" | "past_due" | "cancelled" | "expired";

export interface AccountSubscriptionAttributes {
  id: string;
  userId?: string | null;
  organizationId?: string | null;
  tier: AccountTier;
  pendingTier?: AccountTier | null;
  priceRwf: number;
  status: AccountSubscriptionStatus;
  autoRenew: boolean;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  pastDueSince?: Date | null;
  lastChargeTransactionId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AccountSubscriptionCreationAttributes = Optional<
  AccountSubscriptionAttributes,
  | "id"
  | "userId"
  | "organizationId"
  | "pendingTier"
  | "status"
  | "autoRenew"
  | "pastDueSince"
  | "lastChargeTransactionId"
  | "createdAt"
  | "updatedAt"
>;

export interface FeatureGrantAttributes {
  id: string;
  userId?: string | null;
  organizationId?: string | null;
  feature: string;
  fee?: number | null;
  limitAmount?: number | null;
  isActive: boolean;
  expiresAt?: Date | null;
  note?: string | null;
  grantedByUserId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FeatureGrantCreationAttributes = Optional<
  FeatureGrantAttributes,
  | "id"
  | "userId"
  | "organizationId"
  | "fee"
  | "limitAmount"
  | "isActive"
  | "expiresAt"
  | "note"
  | "grantedByUserId"
  | "createdAt"
  | "updatedAt"
>;

export type TopUpProviderKey = "mtn_momo" | "airtel_money";
export type TopUpStatus = "pending" | "successful" | "failed" | "expired";

export interface TopUpAttributes {
  id: string;
  walletId: string;
  userId?: string | null;
  organizationId?: string | null;
  amount: number;
  currency: string;
  provider: TopUpProviderKey;
  phoneNumber: string;
  note?: string | null;
  status: TopUpStatus;
  simulated: boolean;
  providerReference?: string | null;
  failureReason?: string | null;
  transactionId?: string | null;
  completedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type TopUpCreationAttributes = Optional<
  TopUpAttributes,
  | "id"
  | "userId"
  | "organizationId"
  | "currency"
  | "note"
  | "status"
  | "simulated"
  | "providerReference"
  | "failureReason"
  | "transactionId"
  | "completedAt"
  | "createdAt"
  | "updatedAt"
>;
