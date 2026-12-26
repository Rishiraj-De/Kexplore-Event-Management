import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, MessageCircle, SquarePen, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { Link, useMatch } from 'react-router';
import { useAuth } from '@/context/AuthContext';
import { endpoints } from '@/lib/api';
import { chatThread, registrationStore, toLocalRegistration } from '@/lib/storage';
import { celebrate } from '@/lib/ticket';
import { cn } from '@/lib/utils';
import { Button } from '../ui/Button';
import { EventonMark } from '../ui/Misc';

const SUGGESTIONS = ['Which events are coming up?', 'Show my tickets', 'How do I cancel a booking?', 'How do I host an event?'];
const NEW_CHAT = { messages: [], confirm: false };

/** The chat button and its window. Hidden until the server says that the chatbot is set up. */
export default function ChatWidget() {
  const { user } = useAuth();
  const { data: health } = useQuery({ queryKey: ['health'], queryFn: endpoints.health, staleTime: Infinity });
  return user && health?.chat ? <Chat key={user.id} user={user} /> : null;
}

function Chat({ user }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [threadId, setThreadId] = useState(() => chatThread.get(user.id));
  const panelRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const onEventPage = useMatch('/events/:slug');

  const switchThread = (id) => {
    chatThread.set(user.id, id);
    setThreadId(id);
  };

  // The server keeps the conversation, so it is still here after a page reload.
  const { data: chat = NEW_CHAT, isLoading } = useQuery({
    queryKey: ['chat', threadId],
    queryFn: () =>
      endpoints.chatThread(threadId).catch((err) => {
        if (err.status === 404) switchThread(null);
        throw err;
      }),
    enabled: open && Boolean(threadId),
    staleTime: Infinity,
  });

  const send = useMutation({
    mutationFn: (message) => endpoints.sendChat({ message, threadId: threadId ?? undefined }),
    onSuccess: ({ threadId: id, reply, confirm, registration }, message) => {
      queryClient.setQueryData(['chat', id], (old = NEW_CHAT) => ({
        messages: [...old.messages, { from: 'user', text: message }, { from: 'bot', text: reply }],
        confirm,
      }));
      switchThread(id);
      if (!registration) return;
      // The bot booked or cancelled a ticket: refresh the rest of the site, like the Register page does.
      registrationStore.upsert(toLocalRegistration(registration));
      for (const key of ['events', 'event', 'ticket']) queryClient.invalidateQueries({ queryKey: [key] });
      if (registration.status === 'confirmed') celebrate();
    },
  });

  // On a phone, focusing the text field would open the keyboard over the conversation.
  const focusChat = () => (window.matchMedia('(pointer: fine)').matches ? inputRef : panelRef).current?.focus();

  const ask = (text) => {
    if (!text.trim() || isLoading || send.isPending) return;
    send.mutate(text.trim());
    setDraft('');
    focusChat();
  };

  const startNewChat = () => {
    switchThread(null);
    send.reset();
    focusChat();
  };

  useEffect(() => {
    if (!open) return undefined;
    const chatButton = document.activeElement;
    focusChat();
    return () => chatButton?.focus();
  }, [open]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [open, chat.messages.length, send.status]);

  const unanswered = send.isPending || send.isError;
  const last = chat.messages.length - 1;

  return (
    <div className="no-print">
      <Button
        variant="dark"
        onClick={() => setOpen(true)}
        inert={open}
        aria-label="Ask Eventon"
        aria-haspopup="dialog"
        className={cn(
          'fixed right-4 z-40 size-12 px-0 shadow-soft sm:right-6 sm:w-auto sm:px-5',
          onEventPage ? 'bottom-24 lg:bottom-6' : 'bottom-4 sm:bottom-6', // above the booking bar of the event page
          open && 'opacity-0',
        )}
      >
        <MessageCircle className="size-5" />
        <span className="hidden sm:inline">Ask Eventon</span>
      </Button>

      <AnimatePresence>
        {open && (
          <motion.section
            ref={panelRef}
            role="dialog"
            aria-label="Ask Eventon"
            tabIndex={-1}
            onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
            className="fixed inset-0 z-[70] flex origin-bottom-right flex-col overflow-hidden bg-surface shadow-soft outline-none sm:inset-auto sm:bottom-6 sm:right-6 sm:h-[min(40rem,calc(100dvh-7rem))] sm:w-[25rem] sm:rounded-[28px] sm:border sm:border-line"
            initial={{ opacity: 0, y: 32, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.98 }}
            transition={{ type: 'spring', damping: 28, stiffness: 340 }}
          >
            <div className="flex items-center gap-3 border-b border-line p-3 pl-4">
              <span className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-brand text-brand-ink">
                <EventonMark className="size-9" />
              </span>
              <h2 className="flex-1 text-lg font-bold tracking-tight">Ask Eventon</h2>
              <Button variant="ghost" size="icon" onClick={startNewChat} aria-label="Start a new chat" title="Start a new chat">
                <SquarePen className="size-4.5" />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => setOpen(false)} aria-label="Close chat">
                <X className="size-5" />
              </Button>
            </div>

            <div ref={listRef} role="log" aria-label="Conversation" data-lenis-prevent className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
              {!isLoading && !chat.messages.length && !unanswered && (
                <div className="flex flex-col items-start gap-2">
                  <p className="font-display text-2xl font-bold tracking-tight">Hi {user.name.split(' ')[0]}, what do you need?</p>
                  <p className="mb-3 text-muted">I can find events, book or cancel your tickets, and explain how Eventon works.</p>
                  {SUGGESTIONS.map((text) => (
                    <Button key={text} variant="outline" size="sm" onClick={() => ask(text)}>
                      {text}
                    </Button>
                  ))}
                </div>
              )}

              {chat.messages.map((message, i) =>
                chat.confirm && i === last && !send.isPending ? (
                  <ConfirmTicket key={i} text={message.text} onAnswer={ask} />
                ) : (
                  <Message key={i} {...message} onLinkClick={() => window.innerWidth < 640 && setOpen(false)} />
                ),
              )}

              {unanswered && <Message from="user" text={send.variables} />}
              {(isLoading || send.isPending) && <TypingDots />}
              {send.isError && (
                <div role="alert" className="space-y-2">
                  <p className="text-danger">{send.error.message}</p>
                  <Button variant="outline" size="sm" onClick={() => ask(send.variables)}>
                    Try again
                  </Button>
                </div>
              )}
            </div>

            <form
              className="border-t border-line p-3"
              onSubmit={(e) => {
                e.preventDefault();
                ask(draft);
              }}
            >
              <div className="flex gap-2">
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={1000}
                  aria-label="Your message"
                  placeholder="Ask about events or your tickets"
                  className="h-11 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 outline-none transition placeholder:text-muted focus:border-fg/30 focus:ring-4 focus:ring-brand/20"
                />
                <Button type="submit" size="icon" className="size-11" aria-label="Send message" disabled={!draft.trim() || isLoading || send.isPending}>
                  <ArrowUp className="size-5" />
                </Button>
              </div>
              <p className="mt-2 text-center text-xs text-muted">Answers are written by AI and can be wrong.</p>
            </form>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The page of an event or ticket. In a reply it becomes a link, everything else stays plain text. */
const PAGE = /(\/events\/[a-z0-9-]+|\/tickets\/KX-[A-Z0-9]{4}-[A-Z0-9]{4})/;

function Message({ from, text, onLinkClick }) {
  if (from === 'user') {
    return (
      <p className="ml-auto w-fit max-w-[85%] whitespace-pre-line rounded-2xl rounded-br-md bg-surface-2 px-4 py-2.5 wrap-anywhere">
        <span className="sr-only">You: </span>
        {text}
      </p>
    );
  }
  return (
    <p className="whitespace-pre-line wrap-anywhere">
      <span className="sr-only">Eventon: </span>
      {text.split(PAGE).map((part, i) => {
        if (!PAGE.test(part)) return part;
        const label = part.startsWith('/events') ? 'View event' : 'View ticket';
        return (
          <Link
            key={i}
            to={part}
            onClick={onLinkClick}
            aria-label={`${label} ${part.split('/').pop()}`}
            className="whitespace-nowrap font-medium text-accent underline underline-offset-4"
          >
            {label}
          </Link>
        );
      })}
    </p>
  );
}

/** A booking or cancellation that waits for an answer, drawn as a ticket with a tear-off stub. */
function ConfirmTicket({ text, onAnswer }) {
  const [question, ...details] = text.split('\n');
  return (
    <div className="ticket-notch rounded-3xl bg-brand text-brand-ink [--notch-y:calc(100%-4.25rem)] [--notch:11px]">
      <div className="space-y-1.5 px-5 pb-4 pt-4 text-sm">
        <p className="font-display text-xl font-bold leading-tight tracking-tight">{question}</p>
        {details.map((line) => (
          <p key={line} className="wrap-anywhere">{line}</p>
        ))}
      </div>
      <div className="mx-5 flex h-[4.25rem] items-center gap-2 border-t-2 border-dashed border-brand-ink/30">
        <Button className="h-10 flex-1 bg-brand-ink text-brand hover:shadow-none" onClick={() => onAnswer('Yes')}>
          Yes
        </Button>
        <Button className="h-10 flex-1 border border-brand-ink/40 bg-transparent hover:shadow-none" onClick={() => onAnswer('No')}>
          No
        </Button>
      </div>
    </div>
  );
}

function TypingDots() {
  return (
    <div role="status" className="flex gap-1.5 py-2">
      <span className="sr-only">Eventon is writing an answer</span>
      {[0, 1, 2].map((i) => (
        <span key={i} className="size-2 animate-bounce rounded-full bg-muted" style={{ animationDelay: `${i * 0.15}s` }} />
      ))}
    </div>
  );
}
