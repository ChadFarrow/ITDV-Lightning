import { DOERFELVERSE } from '@/lib/payment-recipients';

/**
 * The promo that "Shuffle All" mixes in. No feed has it, so its payee is written here. The three copies
 * in the page once named "The Doerfels" above the node of steven@getalby.com.
 */
export const PROMO_TRACK = {
  title: 'Into the Doerfelverse True Crime Promo',
  duration: '00:00', // Will be set when audio loads
  url: '/into%20the%20doerfelverse%20true%20crime%20promo.mp3',
  trackNumber: 999,
  image: '/ITDV-lightning-logo.webp',
  artist: 'The Doerfels',
  website: 'https://www.doerfelverse.com/',
  value: {
    type: 'lightning',
    method: 'keysend',
    suggested: '25',
    recipients: [{ ...DOERFELVERSE, name: 'The Doerfels', split: 100, fee: false }],
  },
  feedGuid: 'doerfels-main-feed',
  publisherGuid: 'doerfels-publisher',
};
