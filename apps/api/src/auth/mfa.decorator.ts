import { SetMetadata } from '@nestjs/common';

export const MFA_ENROLLMENT_ROUTE = 'vnumber:mfa-enrollment-route';
export const MfaEnrollmentRoute = () => SetMetadata(MFA_ENROLLMENT_ROUTE, true);
