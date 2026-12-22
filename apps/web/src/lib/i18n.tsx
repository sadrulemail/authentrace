import {
  EVENT_TYPE_INFO,
  LINK_TYPE_LABELS,
  VERDICT_INFO,
  type EventType,
  type ProductLinkType,
  type ReasonCode,
  type Verdict,
} from '@authentrace/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Lang } from './format';
import type { RiskReason } from './types';

/**
 * English and Bangla for everything a consumer sees. The partner portal is English only.
 * Strings take `{name}` placeholders.
 */
const en = {
  'nav.verify': 'Verify a product',
  'nav.portal': 'Partner portal',
  'lang.switch': 'বাংলা',
  'lang.switchLabel': 'বাংলায় দেখুন',

  'home.eyebrow': 'Product authenticity for Bangladesh and its export markets',
  'home.title': 'Is it genuine? Check before you buy.',
  'home.subtitle':
    'Scan the QR code on the pack to see where your product was made, how it reached you, and whether it is authentic.',
  'home.scan': 'Scan QR code',
  'home.or': 'or enter the code',
  'home.paste': 'Paste the link from the QR code',
  'home.pastePlaceholder': 'https://…/01/…/10/…/21/…',
  'home.numbers': 'Type the numbers on the pack',
  'home.gtin': 'GTIN (barcode number)',
  'home.lot': 'Lot / batch',
  'home.serial': 'Serial number',
  'home.check': 'Check product',
  'home.invalidLink': 'That does not look like a product code. Paste the full link from the QR code.',
  'home.invalidFields':
    'Check the numbers: the GTIN has 8, 12, 13 or 14 digits and lot and serial are required.',
  'home.location': 'Share my approximate location to help catch counterfeits',
  'home.locationHint': 'Rounded to about 1 km and used only to spot copied codes. Never linked to you.',
  'home.howTitle': 'How it works',
  'home.how1Title': 'Signed at the factory',
  'home.how1':
    'Every pack gets a unique code, digitally signed by its manufacturer. A copied or invented code fails the check.',
  'home.how2Title': 'Tracked at every hand-over',
  'home.how2':
    'Manufacturers, distributors, shippers and shops record each step. Every record is signed and linked to the one before.',
  'home.how3Title': 'Sealed on a blockchain',
  'home.how3':
    'Fingerprints of the records are anchored on a public blockchain, so nobody can quietly change the history.',
  'home.sectorsTitle': 'Built for the products that matter most',
  'home.pharma': 'Medicines',
  'home.pharmaBody': 'Catch fake and recalled medicines at the pharmacy counter.',
  'home.garment': 'Garments',
  'home.garmentBody': 'Digital product passports for export buyers, from fibre to store.',
  'home.food': 'Food',
  'home.foodBody': 'Origin, allergens and an unbroken cold chain for perishables.',
  'home.export': 'Exporters',
  'home.exportBody': 'Prove origin and spot goods diverted from the market they were made for.',
  'home.standards': 'Built on open standards',

  'scan.title': 'Point the camera at the QR code',
  'scan.close': 'Close',
  'scan.noCamera': 'Could not open the camera. Allow camera access, or enter the code by hand.',
  'scan.notProduct': 'This QR code is not a product code.',

  'verify.checking': 'Checking this product…',
  'verify.error': 'Could not reach the verification service. Check your connection and try again.',
  'verify.retry': 'Try again',
  'verify.another': 'Check another product',
  'verify.checkedAt': 'Checked {date}',
  'verify.code': 'Code',
  'verify.why': 'What we found',
  'verify.product': 'Product',
  'verify.manufacturer': 'Manufacturer',
  'verify.keyFingerprint': 'Signing key',
  'verify.lot': 'Lot',
  'verify.serial': 'Serial',
  'verify.madeOn': 'Made on',
  'verify.expires': 'Expires',
  'verify.facility': 'Made at',
  'verify.origin': 'Country of origin',
  'verify.market': 'Released for sale in',
  'verify.passport': 'Product passport',
  'verify.passportMore': 'More details',
  'verify.journey': 'Journey',
  'verify.journeyEmpty': 'No supply chain records are shown for this code.',
  'verify.recalled': 'This lot was recalled on {date}',
  'verify.recallReason': 'Reason: {reason}',
  'verify.recallAdvice': 'Do not use this product. Return it to the place you bought it.',
  'verify.scansFirst': 'This is the first check of this pack.',
  'verify.scansOneDevice': 'Checked {count} times, all on one device.',
  'verify.scans': 'Checked {count} times on {devices} different devices.',
  'verify.firstScan': 'First checked {date}',
  'verify.proof': 'Verified in your browser',
  'verify.proofIntro':
    'Your browser re-checked the records itself, without trusting our server. Each check uses public keys and cryptographic fingerprints.',
  'verify.checkCode': "Manufacturer's signature on this code",
  'verify.checkKey': 'Same manufacturer key on the production record',
  'verify.checkHashes': 'Fingerprint of {count} record (SHA-256)|Fingerprints of {count} records (SHA-256)',
  'verify.checkSignatures': 'Signatures on every hand-over',
  'verify.checkRecords': 'Every record is about this pack and shown as it was signed',
  'verify.checkProofs': 'Blockchain proof for {count} record|Blockchain proofs for {count} records',
  'verify.skipCode': 'Not checked: the code was typed in, not scanned',
  'verify.skipProofs': 'Records are waiting to be anchored',
  'verify.anchoredOn': 'Anchored on {network}',
  'verify.contract': 'Registry contract',
  'verify.merkleRoot': 'Merkle root',
  'verify.viewTx': 'View transaction',
  'verify.offchain': 'Sealed under a Merkle root (blockchain anchoring is turned off on this server)',
  'verify.pass': 'Passed',
  'verify.fail': 'Failed',
  'verify.skip': 'Not checked',
  'verify.pinTitle': 'Register this pack',
  'verify.pinBody':
    'Scratch the silver panel on the pack and enter the PIN. A PIN works on one phone only, so a copied pack is caught.',
  'verify.pinPlaceholder': 'XXXX-XXXX',
  'verify.pinSubmit': 'Submit PIN',
  'verify.pinIncomplete': 'A PIN has 8 letters and digits. Check the panel and try again.',
  'verify.pinRegistered': 'This pack is registered to your phone.',
  'verify.pinTaken':
    'This pack was already registered with its PIN. If you registered it, you are all set. If the panel on your pack is still unscratched, the pack is likely a copy.',
  'verify.technical': 'Technical details',
  'verify.links': 'From the manufacturer',
  'verify.linksIntro': 'Published by {name} for this product.',

  'report.title': 'Something wrong with this product?',
  'report.intro':
    'Tell the manufacturer. Regulators and the platform operator can read reports too. We never ask for your name.',
  'report.open': 'Report a problem',
  'report.category': 'What is the problem?',
  'report.cat.suspected_counterfeit': 'I think it is fake',
  'report.cat.damaged_packaging': 'Damaged or opened packaging',
  'report.cat.quality_defect': 'Looks, smells or works wrong',
  'report.cat.adverse_reaction': 'Side effect or reaction after use',
  'report.cat.expired': 'Sold after its expiry date',
  'report.cat.other': 'Something else',
  'report.description': 'What happened?',
  'report.descriptionHint': 'At least 10 characters. Describe what you noticed.',
  'report.place': 'Where did you buy it? (optional)',
  'report.placePlaceholder': 'Shop name and area',
  'report.date': 'When did you buy it? (optional)',
  'report.contact': 'Phone or email (optional)',
  'report.contactHint': 'Only if you want the manufacturer to contact you. Shops never see it.',
  'report.adverseNote': 'If you feel unwell, contact a doctor or pharmacist first.',
  'report.submit': 'Send report',
  'report.cancel': 'Cancel',
  'report.sent': 'Thank you. Your report was sent to the manufacturer.',
  'report.duplicate': 'You already reported this today. Your report is with the manufacturer.',
  'report.reference': 'Your reference',
  'report.referenceHint': 'Quote it if you contact the manufacturer or the regulator.',
  'report.error': 'The report could not be sent. Check your connection and try again.',
  'report.tooMany': 'Too many reports from this phone today. Please try again tomorrow.',

  'event.by': 'by {name}',
  'event.to': 'to {name}',
  'event.units': '{count} unit|{count} units',
  'event.temperature': '{value} °C',
  'event.outOfRange': 'outside {range}',
  'event.onchain': 'On blockchain',
  'event.pending': 'Waiting for blockchain',
  'event.sealed': 'Sealed',

  'footer.tagline': 'Open-source supply chain traceability and product authentication.',
  'footer.privacy': 'We never ask for your name or phone number to check a product.',

  'nav.alerts': 'Recalls & alerts',

  'home.tap': 'Tap NFC tag',
  'home.tapTitle': 'Hold your phone against the tag',
  'home.tapHint': 'Touch the tag with the top of your phone and keep it still for a moment.',
  'home.tapFailed': 'Could not read the tag. Try again, or scan the QR code.',
  'home.tapNotProduct': 'This tag does not hold a product code.',
  'home.alertsTitle': 'Recalls and safety alerts',
  'home.alertsBody': 'Recalled lots and warnings about fake products, from manufacturers and regulators.',
  'home.alertsOpen': 'See all alerts',

  'saved.title': 'My products',
  'saved.intro':
    'Saved on this phone only. We check them for recalls and warnings each time you open this page.',
  'saved.save': 'Save to My products',
  'saved.saved': 'Saved to My products',
  'saved.remove': 'Remove',
  'saved.recalled': 'Recalled',
  'saved.warning': 'Warning',
  'saved.clear': 'No recalls',
  'saved.owner': 'You own it',
  'saved.checkFailed': 'Could not check for recalls right now.',

  'notice.counterfeit_warning': 'Counterfeit warning',
  'notice.safety_notice': 'Safety notice',
  'notice.from': 'From {name}, {date}',
  'notice.more': 'Read more',

  'recall.high': 'Serious risk',
  'recall.medium': 'Moderate risk',
  'recall.low': 'Low risk',
  'recall.notice': 'Official recall notice',
  'recall.what': 'What to do',

  'owner.title': 'Ownership',
  'owner.youOwn': 'You are the registered owner of this unit (owner {number}).',
  'owner.since': 'Since {date}',
  'owner.registeredOther': 'This unit has a registered owner. Owners so far: {count}.',
  'owner.previous': 'You owned this unit before. It now belongs to its next owner.',
  'owner.none':
    'Nobody has registered this unit yet. Register it to prove it is yours, to pass it on when you sell it, and to report it if it is stolen.',
  'owner.notSold': 'The buyer can register this unit once a shop records its sale.',
  'owner.ended': 'This unit has left consumer hands: it was returned or recycled.',
  'owner.register': 'Register as owner',
  'owner.registerPin': 'Enter the PIN from under the scratch panel to register.',
  'owner.registered': 'Registered. This phone holds your owner key.',
  'owner.transfer': 'Transfer to a new owner',
  'owner.transferIntro':
    'Give this code to the new owner. They open this page on their phone and enter it. It works once, until {date}.',
  'owner.transferCode': 'Transfer code',
  'owner.transferPending': 'A transfer code is waiting until {date}. Make a new one if you lost it.',
  'owner.transferNew': 'New code',
  'owner.transferCancel': 'Cancel transfer',
  'owner.reportStolen': 'Report stolen',
  'owner.markFound': 'I have it back',
  'owner.stolenNote': 'You reported this unit stolen. Everyone who checks it is warned.',
  'owner.stolenOther': 'Its owner reported this unit stolen. Do not buy it.',
  'owner.accept': 'Bought it from its owner?',
  'owner.acceptIntro': 'Enter the transfer code the owner gave you.',
  'owner.acceptPlaceholder': 'XXXXX-XXXXX',
  'owner.acceptSubmit': 'Take over',
  'owner.accepted': 'You are now the registered owner of this unit.',
  'owner.key': 'Your owner key',
  'owner.keyHint':
    'Keep a copy somewhere safe. On a new phone, open this page and enter the key to move your ownership there.',
  'owner.haveKey': 'New phone? Enter your owner key',
  'owner.keySubmit': 'Use key',
  'owner.keyInvalid': 'An owner key has 32 letters, digits, "-" or "_".',
  'owner.copy': 'Copy',
  'owner.copied': 'Copied',
  'owner.failed': 'That did not work: {message}',

  'dpp.materials': 'Materials',
  'dpp.recycledContent': 'Recycled content',
  'dpp.renewableContent': 'Renewable content',
  'dpp.recycledShare': '{value} % recycled',
  'dpp.renewable': 'renewable',
  'dpp.substances': 'Substances of concern',
  'dpp.substancesIntro': 'The manufacturer declares these substances in the product.',
  'dpp.packaging': 'Packaging',
  'dpp.recyclable': 'Recyclable',
  'dpp.notRecyclable': 'Not recyclable',
  'dpp.recyclablePackaging': '{value} % of the packaging can be recycled',
  'dpp.repair': 'Repair and care',
  'dpp.repairScore': 'Repairability',
  'dpp.warranty': 'Warranty',
  'dpp.months': '{count} month|{count} months',
  'dpp.spareParts': 'Spare parts for',
  'dpp.years': '{count} year|{count} years',
  'dpp.repairGuide': 'Repair guide',
  'dpp.repairService': 'Find a repair service',
  'dpp.repairs': 'Repaired {count} time|Repaired {count} times',
  'dpp.recycling': 'End of life',
  'dpp.recyclableShare': '{value} % of the product can be recycled',
  'dpp.takeBack': 'Take-back programme',

  'alerts.title': 'Recalls and safety alerts',
  'alerts.intro':
    'Lots recalled by their manufacturers or regulators, and warnings about counterfeit products. Compare the lot number on your pack.',
  'alerts.search': 'Product name or barcode',
  'alerts.all': 'All',
  'alerts.recall': 'Recalls',
  'alerts.counterfeit_warning': 'Counterfeit warnings',
  'alerts.safety_notice': 'Safety notices',
  'alerts.kindRecall': 'Recall',
  'alerts.lot': 'Lot {lot}',
  'alerts.by': 'Published by {name}',
  'alerts.empty': 'No alerts match your search.',
  'alerts.more': 'Show more',
  'alerts.count': '{count} alert|{count} alerts',
} as const;

type Key = keyof typeof en;

const bn: Record<Key, string> = {
  'nav.verify': 'পণ্য যাচাই',
  'nav.portal': 'পার্টনার পোর্টাল',
  'lang.switch': 'English',
  'lang.switchLabel': 'View in English',

  'home.eyebrow': 'বাংলাদেশ ও রপ্তানি বাজারের জন্য পণ্যের সত্যতা যাচাই',
  'home.title': 'আসল কি না? কেনার আগে যাচাই করুন।',
  'home.subtitle':
    'প্যাকেটের কিউআর কোড স্ক্যান করে জানুন পণ্যটি কোথায় তৈরি হয়েছে, কীভাবে আপনার কাছে এসেছে এবং এটি আসল কি না।',
  'home.scan': 'কিউআর কোড স্ক্যান করুন',
  'home.or': 'অথবা কোডটি লিখুন',
  'home.paste': 'কিউআর কোডের লিংকটি পেস্ট করুন',
  'home.pastePlaceholder': 'https://…/01/…/10/…/21/…',
  'home.numbers': 'প্যাকেটে ছাপা নম্বরগুলো লিখুন',
  'home.gtin': 'জিটিআইএন (বারকোড নম্বর)',
  'home.lot': 'লট / ব্যাচ',
  'home.serial': 'সিরিয়াল নম্বর',
  'home.check': 'পণ্য যাচাই করুন',
  'home.invalidLink': 'এটি পণ্যের কোড বলে মনে হচ্ছে না। কিউআর কোডের পুরো লিংকটি পেস্ট করুন।',
  'home.invalidFields': 'নম্বরগুলো আবার দেখুন: জিটিআইএন ৮, ১২, ১৩ বা ১৪ অঙ্কের হয়, আর লট ও সিরিয়াল নম্বর আবশ্যক।',
  'home.location': 'নকল ধরতে সাহায্য করতে আমার আনুমানিক অবস্থান শেয়ার করুন',
  'home.locationHint':
    'প্রায় ১ কিলোমিটার পর্যন্ত আনুমানিক রাখা হয় এবং শুধু নকল কোড শনাক্ত করতে ব্যবহৃত হয়। কখনো আপনার পরিচয়ের সাথে যুক্ত হয় না।',
  'home.howTitle': 'কীভাবে কাজ করে',
  'home.how1Title': 'কারখানায় স্বাক্ষরিত',
  'home.how1':
    'প্রতিটি প্যাকেট একটি অনন্য কোড পায়, যা প্রস্তুতকারক ডিজিটালভাবে স্বাক্ষর করে। নকল বা বানানো কোড যাচাইয়ে ধরা পড়ে।',
  'home.how2Title': 'প্রতিটি হাতবদলে ট্র্যাক করা',
  'home.how2':
    'প্রস্তুতকারক, পরিবেশক, পরিবহনকারী ও দোকান প্রতিটি ধাপ রেকর্ড করে। প্রতিটি রেকর্ড স্বাক্ষরিত এবং আগের রেকর্ডের সাথে যুক্ত।',
  'home.how3Title': 'ব্লকচেইনে সিল করা',
  'home.how3': 'রেকর্ডগুলোর ডিজিটাল ছাপ একটি পাবলিক ব্লকচেইনে সংরক্ষিত হয়, তাই কেউ গোপনে ইতিহাস বদলাতে পারে না।',
  'home.sectorsTitle': 'সবচেয়ে গুরুত্বপূর্ণ পণ্যের জন্য তৈরি',
  'home.pharma': 'ওষুধ',
  'home.pharmaBody': 'ফার্মেসির কাউন্টারেই নকল ও প্রত্যাহার করা ওষুধ ধরুন।',
  'home.garment': 'পোশাক',
  'home.garmentBody': 'রপ্তানি ক্রেতাদের জন্য ডিজিটাল পণ্য পাসপোর্ট, সুতা থেকে দোকান পর্যন্ত।',
  'home.food': 'খাদ্য',
  'home.foodBody': 'পচনশীল পণ্যের উৎস, অ্যালার্জেন ও নিরবচ্ছিন্ন কোল্ড চেইন।',
  'home.export': 'রপ্তানিকারক',
  'home.exportBody': 'উৎস প্রমাণ করুন এবং নির্ধারিত বাজার থেকে সরিয়ে নেওয়া পণ্য শনাক্ত করুন।',
  'home.standards': 'উন্মুক্ত মানদণ্ডের উপর তৈরি',

  'scan.title': 'ক্যামেরাটি কিউআর কোডের দিকে ধরুন',
  'scan.close': 'বন্ধ করুন',
  'scan.noCamera': 'ক্যামেরা চালু করা যায়নি। ক্যামেরা ব্যবহারের অনুমতি দিন, অথবা কোডটি হাতে লিখুন।',
  'scan.notProduct': 'এই কিউআর কোডটি কোনো পণ্যের কোড নয়।',

  'verify.checking': 'পণ্যটি যাচাই করা হচ্ছে…',
  'verify.error': 'যাচাইকরণ সেবায় সংযোগ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।',
  'verify.retry': 'আবার চেষ্টা করুন',
  'verify.another': 'আরেকটি পণ্য যাচাই করুন',
  'verify.checkedAt': 'যাচাইয়ের সময়: {date}',
  'verify.code': 'কোড',
  'verify.why': 'যা পাওয়া গেছে',
  'verify.product': 'পণ্য',
  'verify.manufacturer': 'প্রস্তুতকারক',
  'verify.keyFingerprint': 'স্বাক্ষর কী',
  'verify.lot': 'লট',
  'verify.serial': 'সিরিয়াল',
  'verify.madeOn': 'উৎপাদনের তারিখ',
  'verify.expires': 'মেয়াদ শেষ',
  'verify.facility': 'উৎপাদনের স্থান',
  'verify.origin': 'উৎপাদনের দেশ',
  'verify.market': 'বিক্রির জন্য নির্ধারিত দেশ',
  'verify.passport': 'পণ্য পাসপোর্ট',
  'verify.passportMore': 'আরও তথ্য',
  'verify.journey': 'যাত্রাপথ',
  'verify.journeyEmpty': 'এই কোডের জন্য সরবরাহ চেইনের কোনো রেকর্ড দেখানো হচ্ছে না।',
  'verify.recalled': '{date} তারিখে এই লটটি প্রত্যাহার করা হয়েছে',
  'verify.recallReason': 'কারণ: {reason}',
  'verify.recallAdvice': 'এই পণ্যটি ব্যবহার করবেন না। যেখান থেকে কিনেছেন সেখানে ফেরত দিন।',
  'verify.scansFirst': 'এই প্যাকটি এই প্রথম যাচাই করা হলো।',
  'verify.scansOneDevice': 'একটি ডিভাইসে মোট {count} বার যাচাই করা হয়েছে।',
  'verify.scans': '{devices}টি ভিন্ন ডিভাইসে মোট {count} বার যাচাই করা হয়েছে।',
  'verify.firstScan': 'প্রথম যাচাই: {date}',
  'verify.proof': 'আপনার ব্রাউজারে যাচাইকৃত',
  'verify.proofIntro':
    'আমাদের সার্ভারের উপর নির্ভর না করে আপনার ব্রাউজার নিজেই রেকর্ডগুলো আবার যাচাই করেছে। প্রতিটি যাচাই পাবলিক কী ও ক্রিপ্টোগ্রাফিক ছাপ ব্যবহার করে।',
  'verify.checkCode': 'এই কোডে প্রস্তুতকারকের স্বাক্ষর',
  'verify.checkKey': 'উৎপাদন রেকর্ডে প্রস্তুতকারকের একই কী',
  'verify.checkHashes': '{count}টি রেকর্ডের ডিজিটাল ছাপ (SHA-256)',
  'verify.checkSignatures': 'প্রতিটি হাতবদলের স্বাক্ষর',
  'verify.checkRecords': 'প্রতিটি রেকর্ড এই প্যাকেটেরই এবং স্বাক্ষরের সময় যেমন ছিল তেমনই দেখানো হয়েছে',
  'verify.checkProofs': '{count}টি রেকর্ডের ব্লকচেইন প্রমাণ',
  'verify.skipCode': 'যাচাই করা হয়নি: কোডটি স্ক্যান না করে হাতে লেখা হয়েছে',
  'verify.skipProofs': 'রেকর্ডগুলো ব্লকচেইনে সংরক্ষণের অপেক্ষায় আছে',
  'verify.anchoredOn': '{network}-এ সংরক্ষিত',
  'verify.contract': 'রেজিস্ট্রি কন্ট্র্যাক্ট',
  'verify.merkleRoot': 'মার্কল রুট',
  'verify.viewTx': 'লেনদেন দেখুন',
  'verify.offchain': 'মার্কল রুটের অধীনে সিল করা (এই সার্ভারে ব্লকচেইন সংরক্ষণ বন্ধ আছে)',
  'verify.pass': 'সফল',
  'verify.fail': 'ব্যর্থ',
  'verify.skip': 'যাচাই করা হয়নি',
  'verify.pinTitle': 'এই প্যাকেটটি নিবন্ধন করুন',
  'verify.pinBody':
    'প্যাকেটের রূপালি অংশটি ঘষে পিনটি লিখুন। একটি পিন শুধু একটি ফোনেই কাজ করে, তাই নকল প্যাকেট ধরা পড়ে।',
  'verify.pinPlaceholder': 'XXXX-XXXX',
  'verify.pinSubmit': 'পিন জমা দিন',
  'verify.pinIncomplete': 'পিনে ৮টি ইংরেজি অক্ষর ও সংখ্যা থাকে। প্যাকেট দেখে আবার চেষ্টা করুন।',
  'verify.pinRegistered': 'এই প্যাকেটটি আপনার ফোনে নিবন্ধিত।',
  'verify.pinTaken':
    'এই প্যাকেটটি আগেই পিন দিয়ে নিবন্ধন করা হয়েছে। আপনি নিজে নিবন্ধন করে থাকলে আর কিছু করতে হবে না। আপনার প্যাকেটের রূপালি অংশটি এখনো ঘষা না হয়ে থাকলে প্যাকেটটি সম্ভবত নকল।',
  'verify.technical': 'কারিগরি তথ্য',
  'verify.links': 'প্রস্তুতকারকের তথ্য',
  'verify.linksIntro': 'এই পণ্যের জন্য {name} প্রকাশিত।',

  'report.title': 'এই পণ্যে কোনো সমস্যা?',
  'report.intro':
    'প্রস্তুতকারককে জানান। নিয়ন্ত্রক সংস্থা ও প্ল্যাটফর্ম পরিচালকও রিপোর্ট দেখতে পারেন। আমরা কখনো আপনার নাম চাই না।',
  'report.open': 'সমস্যা জানান',
  'report.category': 'সমস্যাটি কী?',
  'report.cat.suspected_counterfeit': 'আমার মনে হয় এটি নকল',
  'report.cat.damaged_packaging': 'প্যাকেট ছেঁড়া বা খোলা',
  'report.cat.quality_defect': 'দেখতে, গন্ধে বা কাজে সমস্যা',
  'report.cat.adverse_reaction': 'ব্যবহারের পর পার্শ্বপ্রতিক্রিয়া',
  'report.cat.expired': 'মেয়াদ শেষ হওয়ার পর বিক্রি',
  'report.cat.other': 'অন্য কিছু',
  'report.description': 'কী ঘটেছে?',
  'report.descriptionHint': 'অন্তত ১০টি অক্ষর। আপনি কী লক্ষ করেছেন তা লিখুন।',
  'report.place': 'কোথা থেকে কিনেছেন? (ঐচ্ছিক)',
  'report.placePlaceholder': 'দোকানের নাম ও এলাকা',
  'report.date': 'কবে কিনেছেন? (ঐচ্ছিক)',
  'report.contact': 'ফোন বা ইমেইল (ঐচ্ছিক)',
  'report.contactHint': 'শুধু যদি চান প্রস্তুতকারক আপনার সাথে যোগাযোগ করুক। দোকান এটি কখনো দেখে না।',
  'report.adverseNote': 'অসুস্থ বোধ করলে আগে একজন ডাক্তার বা ফার্মাসিস্টের সাথে যোগাযোগ করুন।',
  'report.submit': 'রিপোর্ট পাঠান',
  'report.cancel': 'বাতিল',
  'report.sent': 'ধন্যবাদ। আপনার রিপোর্ট প্রস্তুতকারকের কাছে পাঠানো হয়েছে।',
  'report.duplicate': 'আপনি আজ এটি আগেই জানিয়েছেন। আপনার রিপোর্ট প্রস্তুতকারকের কাছে আছে।',
  'report.reference': 'আপনার রেফারেন্স',
  'report.referenceHint': 'প্রস্তুতকারক বা নিয়ন্ত্রক সংস্থার সাথে যোগাযোগের সময় এটি উল্লেখ করুন।',
  'report.error': 'রিপোর্ট পাঠানো যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।',
  'report.tooMany': 'আজ এই ফোন থেকে অনেক রিপোর্ট পাঠানো হয়েছে। অনুগ্রহ করে আগামীকাল আবার চেষ্টা করুন।',

  'event.by': '{name} কর্তৃক',
  'event.to': '{name}-এর কাছে',
  'event.units': '{count}টি ইউনিট',
  'event.temperature': '{value} °সে',
  'event.outOfRange': '{range} সীমার বাইরে',
  'event.onchain': 'ব্লকচেইনে সংরক্ষিত',
  'event.pending': 'ব্লকচেইনের অপেক্ষায়',
  'event.sealed': 'সিল করা',

  'footer.tagline': 'ওপেন-সোর্স সরবরাহ চেইন ট্র্যাকিং ও পণ্যের সত্যতা যাচাই।',
  'footer.privacy': 'পণ্য যাচাই করতে আমরা কখনো আপনার নাম বা ফোন নম্বর চাই না।',

  'nav.alerts': 'প্রত্যাহার ও সতর্কতা',

  'home.tap': 'এনএফসি ট্যাগে ছোঁয়ান',
  'home.tapTitle': 'ফোনটি ট্যাগের উপর ধরুন',
  'home.tapHint': 'ফোনের উপরের অংশ দিয়ে ট্যাগটি ছুঁয়ে কিছুক্ষণ স্থির রাখুন।',
  'home.tapFailed': 'ট্যাগটি পড়া যায়নি। আবার চেষ্টা করুন, অথবা কিউআর কোড স্ক্যান করুন।',
  'home.tapNotProduct': 'এই ট্যাগে কোনো পণ্যের কোড নেই।',
  'home.alertsTitle': 'প্রত্যাহার ও নিরাপত্তা সতর্কতা',
  'home.alertsBody': 'প্রস্তুতকারক ও নিয়ন্ত্রক সংস্থার প্রত্যাহার করা লট এবং নকল পণ্যের সতর্কতা।',
  'home.alertsOpen': 'সব সতর্কতা দেখুন',

  'saved.title': 'আমার পণ্য',
  'saved.intro': 'শুধু এই ফোনে সংরক্ষিত। এই পাতা খুললেই আমরা এগুলোর প্রত্যাহার ও সতর্কতা দেখে নিই।',
  'saved.save': 'আমার পণ্যে রাখুন',
  'saved.saved': 'আমার পণ্যে রাখা হয়েছে',
  'saved.remove': 'সরিয়ে ফেলুন',
  'saved.recalled': 'প্রত্যাহার করা হয়েছে',
  'saved.warning': 'সতর্কতা',
  'saved.clear': 'কোনো প্রত্যাহার নেই',
  'saved.owner': 'আপনার মালিকানায়',
  'saved.checkFailed': 'এই মুহূর্তে প্রত্যাহারের খবর দেখা যাচ্ছে না।',

  'notice.counterfeit_warning': 'নকল পণ্যের সতর্কতা',
  'notice.safety_notice': 'নিরাপত্তা বিজ্ঞপ্তি',
  'notice.from': '{name}, {date}',
  'notice.more': 'বিস্তারিত পড়ুন',

  'recall.high': 'গুরুতর ঝুঁকি',
  'recall.medium': 'মাঝারি ঝুঁকি',
  'recall.low': 'কম ঝুঁকি',
  'recall.notice': 'প্রত্যাহারের আনুষ্ঠানিক বিজ্ঞপ্তি',
  'recall.what': 'যা করবেন',

  'owner.title': 'মালিকানা',
  'owner.youOwn': 'আপনি এই পণ্যের নিবন্ধিত মালিক (মালিক নং {number})।',
  'owner.since': '{date} থেকে',
  'owner.registeredOther': 'এই পণ্যের একজন নিবন্ধিত মালিক আছেন। এ পর্যন্ত মালিক: {count} জন।',
  'owner.previous': 'আপনি আগে এই পণ্যের মালিক ছিলেন। এখন এটি পরবর্তী মালিকের।',
  'owner.none':
    'এই পণ্যটি এখনো কেউ নিবন্ধন করেননি। নিবন্ধন করলে প্রমাণ করতে পারবেন এটি আপনার, বিক্রির সময় হস্তান্তর করতে পারবেন, আর চুরি হলে জানাতে পারবেন।',
  'owner.notSold': 'দোকান বিক্রি রেকর্ড করার পর ক্রেতা এই পণ্যটি নিবন্ধন করতে পারবেন।',
  'owner.ended': 'এই পণ্যটি আর ক্রেতার হাতে নেই: এটি ফেরত দেওয়া বা পুনর্ব্যবহারে দেওয়া হয়েছে।',
  'owner.register': 'মালিক হিসেবে নিবন্ধন করুন',
  'owner.registerPin': 'নিবন্ধনের জন্য রূপালি অংশের নিচের পিনটি লিখুন।',
  'owner.registered': 'নিবন্ধিত হয়েছে। আপনার মালিকানার কী এই ফোনে রাখা আছে।',
  'owner.transfer': 'নতুন মালিকের কাছে হস্তান্তর',
  'owner.transferIntro':
    'কোডটি নতুন মালিককে দিন। তিনি নিজের ফোনে এই পাতা খুলে কোডটি লিখবেন। কোডটি একবারই কাজ করবে, {date} পর্যন্ত।',
  'owner.transferCode': 'হস্তান্তর কোড',
  'owner.transferPending': '{date} পর্যন্ত একটি হস্তান্তর কোড অপেক্ষায় আছে। হারিয়ে গেলে নতুন কোড নিন।',
  'owner.transferNew': 'নতুন কোড',
  'owner.transferCancel': 'হস্তান্তর বাতিল',
  'owner.reportStolen': 'চুরি হয়েছে জানান',
  'owner.markFound': 'পণ্যটি ফিরে পেয়েছি',
  'owner.stolenNote': 'আপনি জানিয়েছেন পণ্যটি চুরি হয়েছে। যে-ই এটি যাচাই করবে, সে সতর্কবার্তা দেখবে।',
  'owner.stolenOther': 'মালিক জানিয়েছেন পণ্যটি চুরি হয়েছে। এটি কিনবেন না।',
  'owner.accept': 'মালিকের কাছ থেকে কিনেছেন?',
  'owner.acceptIntro': 'মালিকের দেওয়া হস্তান্তর কোডটি লিখুন।',
  'owner.acceptPlaceholder': 'XXXXX-XXXXX',
  'owner.acceptSubmit': 'মালিকানা নিন',
  'owner.accepted': 'আপনি এখন এই পণ্যের নিবন্ধিত মালিক।',
  'owner.key': 'আপনার মালিকানার কী',
  'owner.keyHint':
    'কোথাও নিরাপদে একটি কপি রাখুন। নতুন ফোনে এই পাতা খুলে কী-টি লিখলে মালিকানা সেই ফোনে চলে যাবে।',
  'owner.haveKey': 'নতুন ফোন? আপনার মালিকানার কী লিখুন',
  'owner.keySubmit': 'কী ব্যবহার করুন',
  'owner.keyInvalid': 'মালিকানার কী-তে ৩২টি ইংরেজি অক্ষর, সংখ্যা, "-" বা "_" থাকে।',
  'owner.copy': 'কপি',
  'owner.copied': 'কপি হয়েছে',
  'owner.failed': 'কাজটি হয়নি: {message}',

  'dpp.materials': 'উপকরণ',
  'dpp.recycledContent': 'পুনর্ব্যবহৃত উপকরণ',
  'dpp.renewableContent': 'নবায়নযোগ্য উপকরণ',
  'dpp.recycledShare': '{value} % পুনর্ব্যবহৃত',
  'dpp.renewable': 'নবায়নযোগ্য',
  'dpp.substances': 'উদ্বেগজনক রাসায়নিক',
  'dpp.substancesIntro': 'প্রস্তুতকারক জানিয়েছেন পণ্যে এই রাসায়নিকগুলো আছে।',
  'dpp.packaging': 'মোড়ক',
  'dpp.recyclable': 'পুনর্ব্যবহারযোগ্য',
  'dpp.notRecyclable': 'পুনর্ব্যবহারযোগ্য নয়',
  'dpp.recyclablePackaging': 'মোড়কের {value} % পুনর্ব্যবহার করা যায়',
  'dpp.repair': 'মেরামত ও যত্ন',
  'dpp.repairScore': 'মেরামতযোগ্যতা',
  'dpp.warranty': 'ওয়ারেন্টি',
  'dpp.months': '{count} মাস',
  'dpp.spareParts': 'খুচরা যন্ত্রাংশ পাওয়া যাবে',
  'dpp.years': '{count} বছর',
  'dpp.repairGuide': 'মেরামত নির্দেশিকা',
  'dpp.repairService': 'মেরামতের দোকান খুঁজুন',
  'dpp.repairs': '{count} বার মেরামত করা হয়েছে',
  'dpp.recycling': 'ব্যবহারের পরে',
  'dpp.recyclableShare': 'পণ্যের {value} % পুনর্ব্যবহার করা যায়',
  'dpp.takeBack': 'ফেরত নেওয়ার কর্মসূচি',

  'alerts.title': 'প্রত্যাহার ও নিরাপত্তা সতর্কতা',
  'alerts.intro':
    'প্রস্তুতকারক বা নিয়ন্ত্রক সংস্থার প্রত্যাহার করা লট এবং নকল পণ্যের সতর্কতা। আপনার প্যাকেটের লট নম্বর মিলিয়ে দেখুন।',
  'alerts.search': 'পণ্যের নাম বা বারকোড',
  'alerts.all': 'সব',
  'alerts.recall': 'প্রত্যাহার',
  'alerts.counterfeit_warning': 'নকলের সতর্কতা',
  'alerts.safety_notice': 'নিরাপত্তা বিজ্ঞপ্তি',
  'alerts.kindRecall': 'প্রত্যাহার',
  'alerts.lot': 'লট {lot}',
  'alerts.by': 'প্রকাশ করেছে {name}',
  'alerts.empty': 'আপনার খোঁজের সাথে মেলে এমন কোনো সতর্কতা নেই।',
  'alerts.more': 'আরও দেখুন',
  'alerts.count': '{count}টি সতর্কতা',
};

const VERDICTS_BN: Record<Verdict, { label: string; summary: string }> = {
  authentic: {
    label: 'আসল পণ্য',
    summary: 'এই কোডটি প্রস্তুতকারক ইস্যু করেছে এবং এর সব রেকর্ড অক্ষত আছে।',
  },
  caution: {
    label: 'আসল, তবে সতর্কতা আছে',
    summary: 'পণ্যটি আসল, তবে ব্যবহারের আগে নিচের সতর্কতাটি পড়ুন।',
  },
  suspicious: {
    label: 'সন্দেহজনক',
    summary: 'এই কোডে নকলের লক্ষণ দেখা যাচ্ছে। বিক্রেতার কাছে প্রমাণ চান অথবা অন্য কোথাও থেকে কিনুন।',
  },
  recalled: {
    label: 'প্রত্যাহার করা হয়েছে: ব্যবহার করবেন না',
    summary: 'প্রস্তুতকারক এই লটটি প্রত্যাহার করেছে। পণ্যটি দোকানে ফেরত দিন।',
  },
  counterfeit: {
    label: 'সম্ভবত নকল',
    summary: 'এই কোডটি আসল নয়। পণ্যটি ব্যবহার করবেন না এবং বিক্রেতার বিষয়ে কর্তৃপক্ষকে জানান।',
  },
};

const REASONS_BN: Record<ReasonCode, string> = {
  GENUINE_CODE: 'কোডটিতে প্রস্তুতকারকের নিবন্ধিত কী-এর বৈধ ডিজিটাল স্বাক্ষর আছে।',
  FIRST_VERIFICATION: 'আপনিই প্রথম এই পণ্যটি যাচাই করছেন।',
  SIGNATURE_NOT_CHECKED:
    'শুধু নম্বর দিয়ে যাচাই করা হয়েছে। প্রস্তুতকারকের স্বাক্ষরও যাচাই করতে কিউআর কোডটি স্ক্যান করুন।',
  PIN_CLAIMED: 'পিন গৃহীত হয়েছে। প্রথম যাচাইকারী হিসেবে পণ্যটি এখন আপনার নামে নিবন্ধিত।',
  PIN_CONFIRMED: 'পিন নিশ্চিত হয়েছে। আপনি আগেও এই পণ্যটি যাচাই করেছেন।',
  UNKNOWN_CODE: 'এই কোডের কোনো পণ্য প্ল্যাটফর্মে কখনো ইস্যু করা হয়নি।',
  INVALID_SIGNATURE: 'কোডের ডিজিটাল স্বাক্ষর প্রস্তুতকারকের কী-এর সাথে মেলে না।',
  CODE_DECOMMISSIONED: 'এই পণ্যটি ধ্বংস বা প্রত্যাহার করা হয়েছিল। এই কোডসহ কোনো প্যাকেট থাকার কথা নয়।',
  PIN_ALREADY_CLAIMED: 'স্ক্র্যাচ-অফ পিনটি আগেই অন্য একটি ডিভাইসে ব্যবহার করা হয়েছে। প্যাকেটটি সম্ভবত নকল।',
  PIN_MISMATCH: 'স্ক্র্যাচ-অফ পিনটি এই পণ্যের সাথে মেলে না।',
  BATCH_RECALLED: 'এই লটটি প্রত্যাহার করা হয়েছে।',
  EXPIRED: 'এই পণ্যের মেয়াদ শেষ হয়ে গেছে।',
  TEMPERATURE_EXCURSION: 'পরিবহন বা সংরক্ষণের সময় অনুমোদিত সীমার বাইরের তাপমাত্রা রেকর্ড করা হয়েছে।',
  NOT_RELEASED_FOR_SALE:
    'এই পণ্যটি এখনো কোনো খুচরা বিক্রেতার কাছে পৌঁছায়নি। এটি অনুমোদিত সরবরাহ চেইনের বাইরে চলে গিয়ে থাকতে পারে।',
  CLONE_SUSPECTED:
    'এই কোডটি অস্বাভাবিকভাবে অনেকগুলো ভিন্ন ডিভাইসে স্ক্যান করা হয়েছে। আসল পণ্য এত বেশি যাচাই হয় না।',
  IMPOSSIBLE_TRAVEL: 'কোডটি এত কম সময়ে এত দূরের দুটি জায়গায় স্ক্যান হয়েছে, যা কোনো চালানের পক্ষে সম্ভব নয়।',
  MARKET_DIVERSION: 'এই লটটি অন্য একটি দেশে বিক্রির জন্য ছাড়া হয়েছিল।',
  NFC_TAG_VERIFIED: 'এনএফসি ট্যাগটি একবার-ব্যবহারযোগ্য কোড দিয়ে প্রমাণ করেছে যে এটি আসল।',
  NFC_TAG_REPLAYED: 'এই এনএফসি কোডটি আগেই ব্যবহার করা হয়েছে। লিংকটি কপি করা, এইমাত্র ট্যাগ থেকে পড়া নয়।',
  NFC_TAG_INVALID: 'এনএফসি ট্যাগের একবার-ব্যবহারযোগ্য কোডটি এই পণ্যের জন্য বৈধ নয়। ট্যাগটি আসল নয়।',
  NFC_TAG_NOT_PAIRED: 'লিংকে এনএফসি ট্যাগের কোড আছে, কিন্তু এই পণ্যের সাথে কোনো এনএফসি ট্যাগ যুক্ত করা হয়নি।',
  OWNER_VERIFIED: 'আপনি এই পণ্যের নিবন্ধিত মালিক।',
  REPORTED_STOLEN: 'নিবন্ধিত মালিক জানিয়েছেন পণ্যটি চুরি হয়েছে। এটি কিনবেন না; বিক্রেতা বা পুলিশকে জানান।',
  PIN_PREVIOUS_OWNER: 'আপনি আগে এই পণ্যটি নিবন্ধন করেছিলেন। এরপর এটি নতুন মালিকের কাছে হস্তান্তর করা হয়েছে।',
  CODE_RECYCLED: 'এই পণ্যটি ব্যবহারের শেষে পুনর্ব্যবহারের জন্য জমা দেওয়া হয়েছে। এই কোডসহ কোনো প্যাকেট থাকার কথা নয়।',
};

const EVENTS_BN: Record<EventType, string> = {
  commissioned: 'উৎপাদিত ও নিবন্ধিত',
  shipped: 'পাঠানো হয়েছে',
  received: 'গ্রহণ করা হয়েছে',
  stored: 'গুদামে সংরক্ষিত',
  inspected: 'পরিদর্শন করা হয়েছে',
  sold: 'বিক্রি হয়েছে',
  decommissioned: 'বাতিল করা হয়েছে',
  recalled: 'প্রত্যাহার করা হয়েছে',
  packed: 'কেস বা প্যালেটে প্যাক করা হয়েছে',
  unpacked: 'কেস বা প্যালেট থেকে খোলা হয়েছে',
  shipment_cancelled: 'চালান বাতিল করা হয়েছে',
  returned: 'ক্রেতা ফেরত দিয়েছেন',
  owner_registered: 'মালিক নিবন্ধিত হয়েছেন',
  ownership_transferred: 'মালিকানা হস্তান্তর হয়েছে',
  repaired: 'মেরামত করা হয়েছে',
  recycled: 'পুনর্ব্যবহারে দেওয়া হয়েছে',
};

const LINK_TYPES_BN: Record<ProductLinkType, string> = {
  pip: 'পণ্যের তথ্য',
  instructions: 'ব্যবহারবিধি',
  epil: 'রোগীর জন্য নির্দেশিকা',
  smpc: 'পণ্যের বৈশিষ্ট্যের সারসংক্ষেপ (SmPC)',
  safetyInfo: 'নিরাপত্তা তথ্য',
  sustainabilityInfo: 'টেকসইতা ও পুনর্ব্যবহার',
  certificationInfo: 'সনদ ও প্রত্যয়ন',
  allergenInfo: 'অ্যালার্জেন তথ্য',
  nutritionalInfo: 'পুষ্টি তথ্য',
  recipeInfo: 'রেসিপি',
  consumerHandlingStorageInfo: 'ব্যবহার ও সংরক্ষণ নির্দেশনা',
  relatedVideo: 'সম্পর্কিত ভিডিও',
  faqs: 'সাধারণ প্রশ্নোত্তর',
  support: 'সহায়তা',
  registerProduct: 'ক্রয় নিবন্ধন',
  review: 'রিভিউ',
  whatsInTheBox: 'বাক্সে যা আছে',
  quickStartGuide: 'দ্রুত শুরুর নির্দেশিকা',
  brandHomepagePatient: 'রোগীদের জন্য ব্র্যান্ডের তথ্য',
  brandHomepageClinical: 'চিকিৎসা পেশাজীবীদের জন্য তথ্য',
};

const DICTIONARIES: Record<Lang, Record<Key, string>> = { en, bn };
const STORAGE_KEY = 'authentrace.lang';

export type Translate = (key: Key, vars?: Record<string, string | number>) => string;

export interface Translator {
  lang: Lang;
  t: Translate;
  verdict: (verdict: Verdict) => { label: string; summary: string };
  reason: (reason: RiskReason) => string;
  eventLabel: (type: EventType) => string;
  linkType: (type: ProductLinkType) => string;
}

interface I18n extends Translator {
  setLang: (lang: Lang) => void;
}

export function translator(lang: Lang): Translator {
  const dictionary = DICTIONARIES[lang];
  return {
    lang,
    t: (key, vars) => {
      // English entries may hold `singular|plural`; callers pass the number as `n`.
      const [one, other = one] = dictionary[key].split('|') as [string, string?];
      const template = vars?.n === 1 ? one : other;
      return template.replace(/\{(\w+)\}/g, (match, name: string) =>
        vars && name in vars ? String(vars[name]) : match,
      );
    },
    verdict: (verdict) => (lang === 'bn' ? VERDICTS_BN[verdict] : VERDICT_INFO[verdict]),
    // The English messages from the API carry specifics (distances, dates, countries).
    reason: (reason) => (lang === 'bn' ? (REASONS_BN[reason.code] ?? reason.message) : reason.message),
    eventLabel: (type) => (lang === 'bn' ? EVENTS_BN[type] : EVENT_TYPE_INFO[type].label),
    linkType: (type) => (lang === 'bn' ? LINK_TYPES_BN[type] : LINK_TYPE_LABELS[type]),
  };
}

/** For the English-only partner portal. */
export const ENGLISH = translator('en');

const I18nContext = createContext<I18n | null>(null);

function initialLang(): Lang {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'bn') return stored;
  } catch {
    // ignore
  }
  return navigator.language?.toLowerCase().startsWith('bn') ? 'bn' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);

  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'bn' ? 'bn' : 'en';
  }, [lang]);

  const value = useMemo<I18n>(() => ({ ...translator(lang), setLang }), [lang, setLang]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const context = useContext(I18nContext);
  if (!context) throw new Error('useI18n must be used inside <I18nProvider>');
  return context;
}
