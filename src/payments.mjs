export async function refundTelegramPayment({ store, telegram, paymentId, actorId = null }) {
  const begun = await store.beginTelegramRefund(paymentId, actorId);
  if (!begun.shouldCallTelegram) return begun;

  try {
    await telegram.refundStarPayment(
      begun.payment.userId,
      begun.payment.telegramChargeId,
    );
  } catch (error) {
    await store.failTelegramRefund(begun.refund.id, error);
    throw error;
  }

  return store.completeTelegramRefund(begun.refund.id);
}
