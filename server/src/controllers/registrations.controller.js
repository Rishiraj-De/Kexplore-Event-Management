import { Registration } from '../models/Registration.js';
import { bookTicket, cancelTicket, findUserRegistrations, ownsRegistration } from '../services/registrations.js';
import { HttpError } from '../utils/helpers.js';
import { CARD_FIELDS } from './events.controller.js';

const maskEmail = (email) => email.replace(/^(.{2}).*(@.*)$/, (_m, a, b) => `${a}•••${b}`);
const maskPhone = (phone) => phone.replace(/^(\+\d{2,3})\d+(\d{3})$/, (_m, a, b) => `${a} ••••• ${b}`);

export async function createRegistration(req, res) {
  const registration = await bookTicket(req.valid.body, req.user);
  res.status(201).json({ registration });
}

export async function getRegistration(req, res) {
  const registration = await Registration.findOne({ ticketCode: req.params.code.toUpperCase() }).populate(
    'event',
    CARD_FIELDS,
  );
  if (!registration) throw new HttpError(404, 'Ticket not found');

  const json = registration.toJSON();
  if (!ownsRegistration(req.user, registration)) {
    json.email = maskEmail(json.email);
    json.phone = maskPhone(json.phone);
  }
  res.json({ registration: json });
}

export async function myRegistrations(req, res) {
  res.json({ items: await findUserRegistrations(req.user) });
}

/** Lets a device reconcile the tickets it keeps in Local Storage with the server's truth. */
export async function syncRegistrations(req, res) {
  const { codes } = req.valid.body;
  const found = await Registration.find({ ticketCode: { $in: codes } })
    .select('ticketCode status tickets event cancelledAt')
    .populate('event', CARD_FIELDS);
  res.json({ items: found });
}

export async function cancelRegistration(req, res) {
  const registration = await cancelTicket(req.params.code, { user: req.user, email: req.valid.body.email });
  res.json({ registration });
}
