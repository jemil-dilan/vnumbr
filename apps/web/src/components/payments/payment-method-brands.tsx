/**
 * Compact brand marks shown beside a payment method so customers can recognise
 * card networks and mobile-money wallets before choosing a provider.
 *
 * The logos are decorative: the method label and description already carry
 * the accessible name, so the wrapper is hidden from assistive technology.
 */

function MastercardMark() {
  return (
    <svg className="payment-brand-mastercard" viewBox="0 0 36 22" width="36" height="22" fill="none" aria-hidden="true">
      <rect width="36" height="22" rx="4" fill="#F7F8FA" />
      <circle cx="14" cy="11" r="7.5" fill="#EB001B" />
      <circle cx="22" cy="11" r="7.5" fill="#F79E1B" fillOpacity="0.92" />
      <path d="M18 5.1a7.5 7.5 0 0 0 0 11.8A7.5 7.5 0 0 0 18 5.1Z" fill="#FF5F00" />
    </svg>
  );
}

function VisaMark() {
  return (
    <svg className="payment-brand-visa" viewBox="0 0 42 22" width="42" height="22" fill="none" aria-hidden="true">
      <rect width="42" height="22" rx="4" fill="#F7F8FA" />
      <text x="21" y="15.5" textAnchor="middle" fill="#1A1F71" fontFamily="Arial, Helvetica, sans-serif" fontSize="11" fontWeight="800" fontStyle="italic" letterSpacing="-0.4">
        VISA
      </text>
    </svg>
  );
}

function AmexMark() {
  return (
    <svg className="payment-brand-amex" viewBox="0 0 48 22" width="48" height="22" fill="none" aria-hidden="true">
      <rect width="48" height="22" rx="4" fill="#006FCF" />
      <text x="24" y="15" textAnchor="middle" fill="#FFFFFF" fontFamily="Arial, Helvetica, sans-serif" fontSize="8.5" fontWeight="800" letterSpacing="0.2">
        AMEX
      </text>
    </svg>
  );
}

function OrangeMoneyMark() {
  return (
    <svg className="payment-brand-orange" viewBox="0 0 76 22" width="76" height="22" fill="none" aria-hidden="true">
      <rect width="76" height="22" rx="4" fill="#FF7900" />
      <rect x="4" y="5" width="12" height="12" rx="2.5" fill="#111111" />
      <text x="10" y="14.4" textAnchor="middle" fill="#FF7900" fontFamily="Arial, Helvetica, sans-serif" fontSize="8.5" fontWeight="800">
        O
      </text>
      <text x="21" y="12.1" fill="#FFFFFF" fontFamily="Arial, Helvetica, sans-serif" fontSize="6.7" fontWeight="800">
        Orange
      </text>
      <text x="21" y="18.2" fill="#FFFFFF" fontFamily="Arial, Helvetica, sans-serif" fontSize="6.2" fontWeight="700">
        Money
      </text>
    </svg>
  );
}

function MtnMomoMark() {
  return (
    <svg className="payment-brand-mtn" viewBox="0 0 68 22" width="68" height="22" fill="none" aria-hidden="true">
      <rect width="68" height="22" rx="4" fill="#FFCB05" />
      <circle cx="11" cy="11" r="6" fill="#111111" />
      <text x="11" y="13.6" textAnchor="middle" fill="#FFCB05" fontFamily="Arial, Helvetica, sans-serif" fontSize="6" fontWeight="800">
        MTN
      </text>
      <text x="21" y="14.5" fill="#111111" fontFamily="Arial, Helvetica, sans-serif" fontSize="8.2" fontWeight="800">
        MoMo
      </text>
    </svg>
  );
}

export function PaymentMethodBrands({ provider }: { provider: string }) {
  if (provider === 'stripe') {
    return (
      <span className="payment-brand-list" aria-hidden="true">
        <VisaMark />
        <MastercardMark />
        <AmexMark />
      </span>
    );
  }
  if (provider === 'cinetpay') {
    return (
      <span className="payment-brand-list" aria-hidden="true">
        <OrangeMoneyMark />
        <MtnMomoMark />
      </span>
    );
  }
  return null;
}
