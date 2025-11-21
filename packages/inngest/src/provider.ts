import type { PaymentStatus } from "./types";

export interface BitcoinPaymentProvider {
  /**
   * Check payment status for a given address
   */
  checkPaymentStatus(
    address: string,
    expectedAmount: number
  ): Promise<PaymentStatus>;

  /**
   * Get transaction details
   */
  getTransaction(txid: string): Promise<unknown>;
}
