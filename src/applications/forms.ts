import { z } from 'zod';
import { optEmail, optText } from '../common/validation';

/**
 * The three public forms: becoming a member, registering for baptism, and transferring from
 * another church. All answers are stored encrypted.
 */

const yesNo = z.enum(['yes', 'no']);
const optDateText = () => z.preprocess((v) => (v === '' ? null : v), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a full date').nullable()).optional();

const common = {
  fullName: z.string().trim().min(3, 'Please write your full name').max(160),
  gender: z.enum(['MALE', 'FEMALE'], { errorMap: () => ({ message: 'Please choose one' }) }),
  birthDate: optDateText(),
  phone: z.string().trim().min(7, 'Please give a phone number we can reach you on').max(30).regex(/^[+\d][\d\s()-]{6,}$/, 'Use digits, spaces or + only'),
  telegramPhone: optText(30),
  email: optEmail(),
  area: optText(120),
  address: optText(300),
  maritalStatus: z.enum(['SINGLE', 'MARRIED', 'WIDOWED', 'DIVORCED']).optional().nullable(),
  occupation: optText(120),
  consent: z.literal(true, { errorMap: () => ({ message: 'Please agree so we can process your form' }) }),
};

const baptismHistory = {
  baptized: yesNo,
  baptismDate: optDateText(),
  baptismChurch: optText(200),
};

export const APPLICATION_SCHEMAS = {
  MEMBERSHIP: z.object({
    ...common,
    ...baptismHistory,
    salvation: z.string().trim().min(2, 'Tell us roughly when').max(200),
    attendingSince: optText(120),
    ministryInterest: optText(300),
    testimony: z.string().trim().min(20, 'Please write a few sentences').max(4000),
    agreeStatement: z.literal(true, { errorMap: () => ({ message: 'Please confirm you agree with the statement of faith' }) }),
  }),
  BAPTISM: z.object({
    ...common,
    salvation: z.string().trim().min(2, 'Tell us roughly when').max(200),
    previousBaptism: z.enum(['NONE', 'INFANT', 'OTHER']),
    testimony: z.string().trim().min(20, 'Please write a few sentences').max(4000),
    attendClass: z.literal(true, { errorMap: () => ({ message: 'Baptism candidates attend the baptism class first' }) }),
  }),
  TRANSFER: z.object({
    ...common,
    ...baptismHistory,
    previousChurch: z.string().trim().min(2, 'Which church are you coming from?').max(200),
    previousDenomination: optText(120),
    previousCity: optText(120),
    yearsThere: optText(60),
    servedAs: optText(300),
    reason: optText(2000),
    letter: z.enum(['UPLOAD', 'IN_PERSON']),
  }),
} as const;

export type ApplicationTypeKey = keyof typeof APPLICATION_SCHEMAS;

/** Files allowed with an application: PDF and photos of a letter. */
export const DOCUMENT_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
export const MAX_DOCUMENTS = 3;
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;
