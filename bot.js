import 'dotenv/config';
import TelegramBot from 'node-telegram-bot-api';
import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import http from 'node:http';

const token = process.env.TELEGRAM_BOT_TOKEN;
const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const walletNumber = process.env.WALLET_NUMBER || '01862332796';
const apkDownloadUrl = process.env.APK_DOWNLOAD_URL ||
  'https://github.com/501393975/botjs/releases/latest/download/MultiTasker_License_Gated.apk';
const adminPassword = process.env.ADMIN_PASSWORD || 'PooPQ3488';
const adminPin = process.env.ADMIN_PIN || '3488';
const fallbackAdminChatId = process.env.ADMIN_CHAT_ID
  ? Number(process.env.ADMIN_CHAT_ID)
  : null;

if (!token || !supabaseUrl || !serviceKey) {
  throw new Error('Missing bot or Supabase environment variables');
}

const bot = new TelegramBot(token, { polling: true });
const supabase = createClient(supabaseUrl, serviceKey);
const port = Number(process.env.PORT || 10000);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Telegram license bot is running');
}).listen(port, '0.0.0.0', () => {
  console.log(`Health server listening on port ${port}`);
});
const admins = new Set();
const depositDraft = new Map();
const addBalanceDraft = new Map();
const planPrices = [
  { name: '7-day license', days: 7, price: 100 },
  { name: '15-day license', days: 15, price: 180 },
  { name: '30-day license', days: 30, price: 300 },
  { name: '90-day license', days: 90, price: 750 }
];

function mainMenu() {
  return {
    reply_markup: {
      keyboard: [
        ['Buy License Key', 'Top Up'],
        ['Balance', 'License Key Price'],
        ['Admin']
      ],
      resize_keyboard: true
    }
  };
}

async function loadAdmins() {
  const { data, error } = await supabase
    .from('bot_users')
    .select('chat_id')
    .eq('is_admin', true);
  if (!error && data) {
    for (const row of data) admins.add(Number(row.chat_id));
  }
}

loadAdmins().catch(() => {});

async function notifyAdmins(draft, depositId) {
  const { data, error } = await supabase
    .from('bot_users')
    .select('chat_id')
    .eq('is_admin', true);

  const targets = new Set(admins);
  if (!error && data) {
    for (const row of data) targets.add(Number(row.chat_id));
  }
  if (Number.isInteger(fallbackAdminChatId)) targets.add(fallbackAdminChatId);

  for (const adminChatId of targets) {
    await bot.sendPhoto(adminChatId, draft.proofFileId, {
      caption: `Deposit #${depositId}\nUser: ${draft.chatId}\nWallet: ${draft.wallet}\nAmount: ${draft.amount} BDT\nSender: ${draft.sender}\nTxID: ${draft.txid}`,
      reply_markup: {
        inline_keyboard: [[
          { text: 'Approve', callback_data: `approve:${depositId}` },
          { text: 'Reject', callback_data: `reject:${depositId}` }
        ]]
      }
    }).catch((sendError) => {
      console.error('Admin deposit notification failed', adminChatId, sendError);
    });
  }
}

async function getBalance(chatId) {
  const { data, error } = await supabase
    .from('bot_users')
    .select('balance')
    .eq('chat_id', chatId)
    .maybeSingle();
  if (error) {
    console.error('getBalance error', error);
    return 0;
  }
  return Number(data?.balance || 0);
}

async function ensureUser(chatId) {
  await supabase.from('bot_users').upsert({ chat_id: chatId }, { onConflict: 'chat_id' });
}

function makeLicenseKey() {
  return `MT4-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

async function createUnusedKey(chatId, days) {
  for (let i = 0; i < 10; i++) {
    const key = makeLicenseKey();
    const { error } = await supabase.from('license_keys').insert({
      license_key: key,
      duration_days: days,
      status: 'unused',
      telegram_chat_id: chatId
    });
    if (!error) return key;
  }
  throw new Error('Could not generate a unique license key');
}

bot.onText(/\/start/, async (msg) => {
  await ensureUser(msg.chat.id);
  await bot.sendMessage(msg.chat.id,
    'MultiTasker License Bot\nChoose an option below.',
    mainMenu());
});

bot.onText(/\/id/, async (msg) => {
  await ensureUser(msg.chat.id);
  await bot.sendMessage(msg.chat.id, `Your chat ID: ${msg.chat.id}`);
});

bot.on('message', async (msg) => {
  if (!msg.text) return;
  const chatId = msg.chat.id;
  await ensureUser(chatId);

  if (msg.text === 'Buy License Key') {
    const buttons = planPrices.map(p => [{
      text: `${p.name} - ${p.price} BDT`,
      callback_data: `buy:${p.days}:${p.price}`
    }]);
    await bot.sendMessage(chatId, 'Choose a license duration:', {
      reply_markup: { inline_keyboard: buttons }
    });
  } else if (msg.text === 'Top Up') {
    depositDraft.set(chatId, { step: 'wallet' });
    await bot.sendMessage(chatId, 'Choose wallet:', {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Nagad', callback_data: 'wallet:Nagad' }],
          [{ text: 'bKash', callback_data: 'wallet:bKash' }]
        ]
      }
    });
  } else if (msg.text === 'Balance') {
    const balance = await getBalance(chatId);
    await bot.sendMessage(chatId, `Your balance: ${balance.toFixed(2)} BDT`, mainMenu());
  } else if (msg.text === 'License Key Price') {
    await bot.sendMessage(chatId,
      planPrices.map(p => `${p.name}: ${p.price} BDT`).join('\n'),
      mainMenu());
  } else if (msg.text === 'Admin') {
    await bot.sendMessage(chatId, 'Send: ADMIN_PASSWORD ADMIN_PIN');
  } else if (msg.text.startsWith('ADMIN_PASSWORD') || msg.text.startsWith('PooPQ3488')) {
    const parts = msg.text.trim().split(/\s+/);
    if (parts[0] === adminPassword && parts[1] === adminPin) {
      admins.add(chatId);
      await supabase.from('bot_users').update({ is_admin: true }).eq('chat_id', chatId);
      await bot.sendMessage(chatId, 'Admin login successful.', {
        reply_markup: {
          keyboard: [
            ['Pending Deposits', 'Add Balance'],
            ['Back']
          ],
          resize_keyboard: true
        }
      });
    } else {
      await bot.sendMessage(chatId, 'Invalid admin password or PIN.');
    }
  } else if (admins.has(chatId) && msg.text === 'Add Balance') {
    addBalanceDraft.set(chatId, { step: 'chatId' });
    await bot.sendMessage(chatId, 'Send the user chat ID.');
  } else if (admins.has(chatId) && msg.text === 'Back') {
    addBalanceDraft.delete(chatId);
    depositDraft.delete(chatId);
    await bot.sendMessage(chatId, 'Admin menu closed.', mainMenu());
  } else if (admins.has(chatId) && addBalanceDraft.has(chatId)) {
    const draft = addBalanceDraft.get(chatId);
    if (draft.step === 'chatId') {
      const targetChatId = Number(msg.text.trim());
      if (!Number.isInteger(targetChatId)) {
        await bot.sendMessage(chatId, 'Invalid chat ID.');
        return;
      }
      draft.targetChatId = targetChatId;
      draft.step = 'amount';
      await bot.sendMessage(chatId, 'Send the balance amount in BDT.');
    } else if (draft.step === 'amount') {
      const amount = Number(msg.text.trim());
      if (!Number.isFinite(amount) || amount <= 0) {
        await bot.sendMessage(chatId, 'Enter a valid amount.');
        return;
      }
      const balance = await getBalance(draft.targetChatId);
      await supabase.from('bot_users')
        .update({ balance: balance + amount })
        .eq('chat_id', draft.targetChatId);
      addBalanceDraft.delete(chatId);
      await bot.sendMessage(chatId, `${amount.toFixed(2)} BDT added to chat ${draft.targetChatId}.`);
      await bot.sendMessage(draft.targetChatId, `Admin added ${amount.toFixed(2)} BDT to your balance.`);
    }
  } else if (depositDraft.has(chatId)) {
    const draft = depositDraft.get(chatId);
    if (draft.step === 'amount') {
      const amount = Number(msg.text);
      if (!Number.isFinite(amount) || amount <= 0) {
        await bot.sendMessage(chatId, 'Enter a valid amount.');
        return;
      }
      draft.amount = amount;
      draft.step = 'sender';
      await bot.sendMessage(chatId, 'Send the mobile number used for payment.');
    } else if (draft.step === 'sender') {
      draft.sender = msg.text.trim();
      draft.step = 'txid';
      await bot.sendMessage(chatId, 'Send transaction ID (bKash/Nagad TrxID).');
    } else if (draft.step === 'txid') {
      draft.txid = msg.text.trim();
      draft.step = 'proof';
      await bot.sendMessage(chatId,
        'Thank you. Please send the payment screenshot now.\nPlease wait for admin approval.');
    }
  } else if (admins.has(chatId) && msg.text === 'Pending Deposits') {
    const { data } = await supabase
      .from('deposit_requests')
      .select('*')
      .eq('status', 'pending')
      .order('created_at', { ascending: false });
    if (!data?.length) {
      await bot.sendMessage(chatId, 'No pending deposits.');
    } else {
      for (const row of data) {
        await bot.sendMessage(chatId,
          `Deposit #${row.id}\nUser: ${row.telegram_chat_id}\nAmount: ${row.amount} BDT\nTxID: ${row.txid || '-'}`,
          { reply_markup: { inline_keyboard: [[
            { text: 'Approve', callback_data: `approve:${row.id}` },
            { text: 'Reject', callback_data: `reject:${row.id}` }
          ]] } });
      }
    }
  }
});

bot.on('callback_query', async (query) => {
 try {
  const chatId = query.message.chat.id;
  const data = query.data || '';
  await bot.answerCallbackQuery(query.id);

  if (data === 'open_topup') {
    depositDraft.set(chatId, { step: 'wallet' });
    await bot.sendMessage(chatId, 'Choose wallet:', {
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Nagad', callback_data: 'wallet:Nagad' }],
          [{ text: 'bKash', callback_data: 'wallet:bKash' }]
        ]
      }
    });
  } else if (data.startsWith('wallet:')) {
    const wallet = data.split(':')[1];
    depositDraft.set(chatId, { step: 'amount', wallet });
    await bot.sendMessage(chatId,
      `Wallet: ${wallet}\nSend Money to this number:\n<code>${walletNumber}</code>\n\nEnter the deposit amount in BDT.`,
      { parse_mode: 'HTML' });
  } else if (data.startsWith('buy:')) {
    const [, daysText, priceText] = data.split(':');
    const days = Number(daysText);
    const price = Number(priceText);
    const balance = await getBalance(chatId);
    if (balance < price) {
      await bot.sendMessage(chatId,
        `Insufficient balance.\nRequired: ${price} BDT\nYour balance: ${balance.toFixed(2)} BDT\n\nPlease Top Up first.`,
        { reply_markup: { inline_keyboard: [[
          { text: 'Top Up', callback_data: 'open_topup' }
        ]] } });
      return;
    }
    const key = await createUnusedKey(chatId, days);
    await supabase.from('bot_users').update({ balance: balance - price }).eq('chat_id', chatId);
    await bot.sendMessage(chatId,
      `Payment successful.\nLicense key: \`${key}\`\nValid for ${days} days.\nThis key can activate one device only.\n\nDownload APK:\n${apkDownloadUrl}`,
      { parse_mode: 'Markdown', disable_web_page_preview: false });
  } else if (data.startsWith('approve:') || data.startsWith('reject:')) {
    if (!admins.has(chatId)) return;
    const [action, idText] = data.split(':');
    const id = Number(idText);
    const { data: request } = await supabase
      .from('deposit_requests')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (!request || request.status !== 'pending') return;

    if (action === 'approve') {
      const balance = await getBalance(request.telegram_chat_id);
      await supabase.from('bot_users')
        .update({ balance: balance + Number(request.amount) })
        .eq('chat_id', request.telegram_chat_id);
      await supabase.from('deposit_requests')
        .update({ status: 'approved', reviewed_at: new Date().toISOString() })
        .eq('id', id);
      await bot.sendMessage(request.telegram_chat_id,
        `Deposit approved. ${request.amount} BDT added to your balance.`);
    } else {
      await supabase.from('deposit_requests')
        .update({ status: 'rejected', reviewed_at: new Date().toISOString() })
        .eq('id', id);
      await bot.sendMessage(request.telegram_chat_id, 'Your deposit request was rejected.');
    }
  }
 } catch (error) {
   console.error('callback_query error', error);
   if (query?.message?.chat?.id) {
     await bot.sendMessage(query.message.chat.id,
       'Something went wrong. Please try again or use /start.');
   }
 }
});

bot.on('photo', async (msg) => {
  const chatId = msg.chat.id;
  const draft = depositDraft.get(chatId);
  if (!draft || draft.step !== 'proof') {
    await bot.sendMessage(chatId, 'Please start Top Up first and follow the deposit steps.');
    return;
  }

  draft.proofFileId = msg.photo.at(-1).file_id;
  const { data, error } = await supabase.from('deposit_requests').insert({
    telegram_chat_id: chatId,
    wallet_name: draft.wallet,
    sender_number: draft.sender,
    amount: draft.amount,
    txid: draft.txid,
    proof_file_id: draft.proofFileId
  }).select('id').single();

  if (error) {
    await bot.sendMessage(chatId, 'Could not submit deposit. Please try again.');
    return;
  }

  depositDraft.delete(chatId);
  await bot.sendMessage(chatId, 'Deposit request submitted. Wait for admin approval.', mainMenu());
  await notifyAdmins({ ...draft, chatId }, data.id);
});

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection', reason);
});
