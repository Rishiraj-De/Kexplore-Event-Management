import { z } from 'zod';
import { buildFilter, CARD_FIELDS } from '../controllers/events.controller.js';
import { Event } from '../models/Event.js';
import { Registration } from '../models/Registration.js';
import { bookTicket, cancelTicket, checkBooking, findUserRegistrations, ownsRegistration } from '../services/registrations.js';
import { CATEGORIES, MAX_TICKETS_PER_REGISTRATION } from '../utils/constants.js';
import { HttpError } from '../utils/helpers.js';
import { registrationSchema } from '../validators/schemas.js';
import { searchDocs } from './rag.js';

/**
 * What the agent can do. Three safety rules:
 *   • The user comes from the login session (chat.user). The model cannot choose who it acts for.
 *   • Every input is checked with Zod before a tool runs.
 *   • book_ticket and cancel_ticket only prepare the action. runAction() does it after the user says yes.
 */

const dateFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});
const formatWhen = (event) => `${dateFormat.formatRange(event.startDate, event.endDate)} IST`;
const formatPrice = (rupees) => (rupees ? `₹${rupees.toLocaleString('en-IN')}` : 'Free');
const formatTickets = (n) => `${n} ticket${n === 1 ? '' : 's'}`;

/** The part of an event the model gets to see. */
const toEvent = (event) => ({
  slug: event.slug,
  page: `/events/${event.slug}`,
  title: event.title,
  category: event.category,
  when: formatWhen(event),
  ended: event.endDate < new Date(),
  mode: event.mode,
  venue: `${event.venue.name}, ${event.venue.city}`,
  price: formatPrice(event.price),
  seatsLeft: Math.max(0, event.capacity - event.registeredCount),
  summary: event.shortDescription,
});

const slug = z.string().max(120).describe('The slug of the event, exactly as returned by search_events');

async function findEvent(eventSlug) {
  const event = await Event.findOne({ slug: eventSlug, status: 'published' });
  if (!event) throw new HttpError(404, 'No event has this slug. Use search_events to find the right one');
  return event;
}

const lastPhoneOf = async (user) => (await Registration.findOne({ user: user._id }).sort({ createdAt: -1 }))?.phone;

/** Keeps the action on the conversation until the user answers. */
function askUserToConfirm(chat, action) {
  if (chat.pendingAction) throw new HttpError(409, 'Only one booking or cancellation at a time. Another one is waiting for the user');
  chat.pendingAction = action;
  return 'Waiting for the user to confirm. Nothing has changed yet.';
}

const tools = {
  search_events: {
    description: 'Find events on Eventon. Use it for any question about which events exist, their dates, prices or free seats.',
    input: z.object({
      keyword: z.string().max(80).optional().describe('One word from the title, tags, venue, city or organiser, such as "comedy". Leave it out to list all events'),
      category: z.enum(CATEGORIES).optional(),
      when: z.enum(['upcoming', 'week', 'month', 'past']).default('upcoming').describe('week is the next 7 days, month the next 31'),
      price: z.enum(['free', 'paid']).optional(),
      mode: z.enum(['offline', 'online']).optional(),
    }),
    async run({ keyword, ...filters }) {
      const filter = buildFilter({ q: keyword, ...filters });
      const events = await Event.find(filter).sort({ startDate: 1 }).limit(12).select(CARD_FIELDS);
      return { found: await Event.countDocuments(filter), events: events.map(toEvent) };
    },
  },

  get_event_details: {
    description: 'Get the full description, schedule, speakers and address of one event.',
    input: z.object({ slug }),
    async run(input) {
      const event = await findEvent(input.slug);
      const { description, agenda, speakers, faqs, venue, organizer } = event.toObject();
      return { ...toEvent(event), description, agenda, speakers, faqs, address: venue.address, organiser: organizer.name };
    },
  },

  get_my_tickets: {
    description: "Get this user's own tickets, newest first, with their ticket codes and status.",
    input: z.object({}),
    async run(_input, chat) {
      const registrations = await findUserRegistrations(chat.user);
      return registrations.slice(0, 20).map((reg) => ({
        ticketCode: reg.ticketCode,
        page: `/tickets/${reg.ticketCode}`,
        status: reg.status,
        tickets: reg.tickets,
        event: reg.event ? toEvent(reg.event) : 'This event was removed',
      }));
    },
  },

  search_help_docs: {
    description: 'Search the Eventon help documents. Use it for questions about how Eventon works and its rules, such as cancelling, payments or hosting.',
    input: z.object({ question: z.string().max(300) }),
    run: ({ question }) => searchDocs(question),
  },

  book_ticket: {
    description: 'Prepare a booking for this user. The app then shows the details and asks the user to confirm, so do not ask for confirmation yourself.',
    input: z.object({
      slug,
      tickets: z.number().int().min(1).max(MAX_TICKETS_PER_REGISTRATION),
      phone: z.string().optional().describe('With country code, such as +919876543210. Add +91 to a 10-digit Indian number. Leave it out if the user gave none'),
    }),
    async run(input, chat) {
      const { user } = chat;
      const { tickets } = input;
      const event = await findEvent(input.slug);
      const phone = input.phone ?? (await lastPhoneOf(user));
      if (!phone) throw new HttpError(422, 'A phone number is needed for the ticket. Ask the user for it');

      // The same checks as the booking form on the website.
      const booking = registrationSchema.parse({ eventId: event.id, name: user.name, email: user.email, phone, tickets });
      await checkBooking(booking);

      const price = event.price ? `${formatPrice(event.price * tickets)} in total (no payment is taken in this demo)` : 'Free';
      return askUserToConfirm(chat, {
        type: 'book',
        booking,
        question: [
          `Book ${formatTickets(tickets)} for ${event.title}?`,
          formatWhen(event),
          price,
          `For ${booking.name}, ${booking.email}, ${booking.phone}`,
          'By confirming you accept the event code of conduct. Your details are shared with the organiser for check-in.',
        ].join('\n'),
      });
    },
  },

  cancel_ticket: {
    description: "Prepare the cancellation of one of this user's bookings. The app then asks the user to confirm, so do not ask for confirmation yourself.",
    input: z.object({ ticketCode: z.string().max(20).describe('Such as KX-AB12-CD34. Use get_my_tickets to find it') }),
    async run({ ticketCode }, chat) {
      const reg = await Registration.findOne({ ticketCode: ticketCode.toUpperCase() }).populate('event', CARD_FIELDS);
      // The same answer for "does not exist" and "belongs to someone else", so codes cannot be guessed.
      if (!reg?.event || !ownsRegistration(chat.user, reg)) throw new HttpError(404, 'This user has no ticket with that code');
      if (reg.status === 'cancelled') throw new HttpError(409, 'This ticket is already cancelled');
      if (reg.event.endDate < new Date()) throw new HttpError(410, 'This event is over, so its ticket cannot be cancelled');

      return askUserToConfirm(chat, {
        type: 'cancel',
        ticketCode: reg.ticketCode,
        question: [
          `Cancel ${formatTickets(reg.tickets)} for ${reg.event.title}?`,
          formatWhen(reg.event),
          `Ticket code ${reg.ticketCode}`,
          'Your seats are released for other people.',
        ].join('\n'),
      });
    },
  },
};

/** The tool list in the format the Claude API expects. */
export const toolDefinitions = Object.entries(tools).map(([name, { description, input }]) => ({
  name,
  description,
  input_schema: z.toJSONSchema(input, { io: 'input' }),
}));

/** Runs one tool call. A failure goes back to the model as text, so it can explain it or try something else. */
export async function runTool({ id, name, input }, chat) {
  const result = { type: 'tool_result', tool_use_id: id };
  try {
    const output = await tools[name].run(tools[name].input.parse(input), chat);
    return { ...result, content: JSON.stringify(output) };
  } catch (err) {
    return { ...result, is_error: true, content: explain(err) };
  }
}

function explain(err) {
  if (err instanceof HttpError) return err.message;
  if (err instanceof z.ZodError) return err.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('. ');
  console.error('✖ Tool failed:', err);
  return 'This tool has a technical problem right now.';
}

/** Runs after the user said yes. No model is involved, so the ticket code in the reply is always real. */
export async function runAction(action, user) {
  try {
    if (action.type === 'book') {
      const registration = await bookTicket(action.booking, user);
      const { ticketCode, event } = registration;
      return { reply: `Booked! See you at ${event.title}. Your ticket code is ${ticketCode} and your QR ticket is at /tickets/${ticketCode}`, registration };
    }
    const registration = await cancelTicket(action.ticketCode, { user });
    return { reply: `Your booking for ${registration.event.title} is cancelled and the seats are released.`, registration };
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return { reply: `That did not work: ${err.message}.` };
  }
}
