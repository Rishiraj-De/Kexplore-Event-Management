import mongoose from 'mongoose';
import { CARD_FIELDS } from '../controllers/events.controller.js';
import { Event } from '../models/Event.js';
import { Registration } from '../models/Registration.js';
import { createTicketCode, HttpError } from '../utils/helpers.js';

/**
 * Booking rules, in one place. The REST API and the chatbot both call these functions,
 * so the bot can never do something the website would not allow.
 */

export const ownsRegistration = (user, reg) =>
  Boolean(user && (String(reg.user) === String(user._id) || reg.email === user.email));

export const findUserRegistrations = (user) =>
  Registration.find({ $or: [{ user: user._id }, { email: user.email }] })
    .sort({ createdAt: -1 })
    .populate('event', CARD_FIELDS);

/** Throws when this booking isn't allowed right now (gone, ended, duplicate or full). Changes nothing. */
export async function checkBooking({ eventId, email, tickets }, session = null) {
  const event = await Event.findOne({ _id: eventId, status: 'published' }).session(session);
  if (!event) throw new HttpError(404, 'This event no longer exists');
  if (event.endDate < new Date()) throw new HttpError(410, 'Registrations are closed — this event has ended');

  const duplicate = await Registration.exists({ event: eventId, email, status: 'confirmed' }).session(session);
  if (duplicate) {
    throw new HttpError(409, 'You are already registered for this event', {
      email: 'This email already has a ticket for this event',
    });
  }

  const seatsLeft = event.capacity - event.registeredCount;
  if (tickets > seatsLeft) {
    throw new HttpError(
      409,
      seatsLeft <= 0 ? 'Sorry — this event is sold out' : `Only ${seatsLeft} seat${seatsLeft === 1 ? '' : 's'} left`,
      seatsLeft > 0 ? { tickets: `Only ${seatsLeft} left` } : undefined,
    );
  }
  return event;
}

/**
 * Register for an event. Runs inside a MongoDB transaction so the seat counter and the
 * registration document can never drift apart — even when two people grab the last seat at once.
 */
export async function bookTicket(booking, user) {
  const { eventId, name, email, phone, organization, tickets } = booking;
  const session = await mongoose.startSession();
  let registration;

  try {
    await session.withTransaction(async () => {
      await checkBooking(booking, session);

      const { modifiedCount } = await Event.updateOne(
        { _id: eventId, $expr: { $lte: [{ $add: ['$registeredCount', tickets] }, '$capacity'] } },
        { $inc: { registeredCount: tickets } },
        { session },
      );
      if (!modifiedCount) throw new HttpError(409, 'Sorry — this event is sold out');

      [registration] = await Registration.create(
        [{ ticketCode: createTicketCode(), event: eventId, user: user?._id, name, email, phone, organization, tickets }],
        { session },
      );
    });
  } finally {
    await session.endSession();
  }

  return registration.populate('event', CARD_FIELDS);
}

/** Cancel a ticket and release its seats. Allowed for its owner, or for anyone who knows the code and its email. */
export async function cancelTicket(code, { user, email }) {
  const session = await mongoose.startSession();
  let registration;

  try {
    await session.withTransaction(async () => {
      registration = await Registration.findOne({ ticketCode: code.toUpperCase() }).session(session);
      if (!registration) throw new HttpError(404, 'Ticket not found');
      if (!ownsRegistration(user, registration) && registration.email !== email) {
        throw new HttpError(403, 'Only the ticket holder can cancel this registration');
      }
      if (registration.status === 'cancelled') return;

      registration.status = 'cancelled';
      registration.cancelledAt = new Date();
      await registration.save({ session });
      await Event.updateOne(
        { _id: registration.event, registeredCount: { $gte: registration.tickets } },
        { $inc: { registeredCount: -registration.tickets } },
        { session },
      );
    });
  } finally {
    await session.endSession();
  }

  return registration.populate('event', CARD_FIELDS);
}
