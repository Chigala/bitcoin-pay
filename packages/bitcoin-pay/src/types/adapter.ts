import type {
  PaymentIntent,
  DepositAddress,
  TxObservation,
  MagicLinkToken,
  Customer,
} from "./models";

/**
 * Core Storage Adapter - Minimal required for payment processing
 */
export interface StorageAdapter {
  // Payment Intents
  createPaymentIntent(
    data: Omit<PaymentIntent, "id" | "createdAt" | "updatedAt">
  ): Promise<PaymentIntent>;
  getPaymentIntent(id: string): Promise<PaymentIntent | null>;
  updatePaymentIntent(
    id: string,
    data: Partial<PaymentIntent>
  ): Promise<PaymentIntent>;
  listPaymentIntentsByStatus(
    status: PaymentIntent["status"]
  ): Promise<PaymentIntent[]>;

  // Deposit Addresses (HD Wallet)
  createDepositAddress(
    data: Omit<DepositAddress, "id" | "createdAt" | "updatedAt">
  ): Promise<DepositAddress>;
  getDepositAddress(id: string): Promise<DepositAddress | null>;
  getDepositAddressByAddress(address: string): Promise<DepositAddress | null>;
  getUnassignedAddress(): Promise<DepositAddress | null>;
  assignAddressToIntent(
    addressId: string,
    intentId: string
  ): Promise<DepositAddress>;
  unassignAddress(addressId: string): Promise<void>;
  getNextDerivationIndex(): Promise<number>;
  listAssignedAddresses(): Promise<DepositAddress[]>;

  // Transaction Observations (Blockchain Data)
  createTxObservation(
    data: Omit<TxObservation, "id" | "createdAt" | "updatedAt">
  ): Promise<TxObservation>;
  upsertTxObservation(
    data: Omit<TxObservation, "id" | "createdAt" | "updatedAt">
  ): Promise<TxObservation>;
  getTxObservationsByIntent(intentId: string): Promise<TxObservation[]>;
  getTxObservationByTxid(txid: string): Promise<TxObservation | null>;
  getTxObservationByTxidVout(
    txid: string,
    vout: number
  ): Promise<TxObservation | null>;
  updateTxObservation(
    id: string,
    data: Partial<TxObservation>
  ): Promise<TxObservation>;
  listPendingTxObservations(): Promise<TxObservation[]>;

  // Magic Links (Authentication)
  createMagicLinkToken(
    data: Omit<MagicLinkToken, "id" | "createdAt">
  ): Promise<MagicLinkToken>;
  getMagicLinkToken(token: string): Promise<MagicLinkToken | null>;
  consumeMagicLinkToken(id: string): Promise<void>;

  // Customers (Optional in core, but common)
  createCustomer?(
    data: Omit<Customer, "id" | "createdAt" | "updatedAt">
  ): Promise<Customer>;
  getCustomer?(id: string): Promise<Customer | null>;
  getCustomerByEmail?(email: string): Promise<Customer | null>;
  updateCustomer?(id: string, data: Partial<Customer>): Promise<Customer>;

  // System metadata (Generic store for plugins/internals)
  getMetadata?(key: string): Promise<string | null>;
  setMetadata?(key: string, value: string): Promise<void>;
}
