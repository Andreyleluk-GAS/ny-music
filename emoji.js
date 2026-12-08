/* Умный подбор новогоднего/музыкального эмодзи по смыслу названия и артиста */
(function (root) {
  'use strict';

  const RULES = [
    { keys: ['елк', 'ёлк', 'елоч', 'ёлоч', 'fir', 'pine', 'christmas tree', 'forest', 'лес'], emojis: ['🎄', '🌲', '✨'] },
    { keys: ['снег', 'снеж', 'вьюг', 'метел', 'пург', 'мороз', 'зим', 'winter', 'snow', 'frost', 'cold', 'blizzard'], emojis: ['❄️', '🌨️', '☃️', '⛄'] },
    { keys: ['снеговик', 'snowman', 'frosty'], emojis: ['☃️', '⛄', '❄️'] },
    { keys: ['дед мороз', 'дедушк', 'санта', 'santa', 'claus', 'николай'], emojis: ['🎅', '🤶', '🧣'] },
    { keys: ['олен', 'deer', 'reindeer', 'rudolph', 'рудольф'], emojis: ['🦌', '🛷', '🌟'] },
    { keys: ['колокол', 'бубенц', 'звон', 'звенит', 'bell', 'jingle', 'chime'], emojis: ['🔔', '🛎️', '✨'] },
    { keys: ['подар', 'сюрприз', 'рождеств', 'christmas', 'xmas', 'gift', 'present', 'wish'], emojis: ['🎁', '🎀', '🌟'] },
    { keys: ['конь', 'кон', 'лошад', 'тройк', 'сани', 'санк', 'sleigh', 'horse', 'ride'], emojis: ['🛷', '🐎', '🐴'] },
    { keys: ['звезд', 'звёзд', 'неб', 'лун', 'ноч', 'сиян', 'star', 'night', 'moon', 'shine', 'sky'], emojis: ['🌟', '⭐', '🌠', '🌙'] },
    { keys: ['огон', 'огн', 'свеч', 'камин', 'тепл', 'плам', 'fire', 'candle', 'warm', 'flame', 'cozy'], emojis: ['🕯️', '🔥', '🧣'] },
    { keys: ['праздн', 'новый год', 'новогод', 'happy new year', 'new year', 'вечер', 'карнавал', 'салют', 'фейерверк', 'курант', 'полноч', 'шампан'], emojis: ['🎉', '🎊', '🎇', '🎆', '🥂', '🍾'] },
    { keys: ['коньк', 'лед', 'лёд', 'каток', 'лыж', 'ice', 'skate', 'ski'], emojis: ['⛸️', '🎿', '❄️'] },
    { keys: ['шарф', 'варежк', 'свитер', 'шапк', 'какао', 'кофе', 'чай', 'scarf', 'cocoa', 'coffee', 'tea', 'mitten'], emojis: ['🧣', '🧤', '☕'] },
    { keys: ['чуд', 'волшеб', 'сказк', 'мечт', 'ангел', 'magic', 'wonder', 'miracle', 'dream', 'angel', 'fairy'], emojis: ['✨', '🪄', '🧚', '💫'] },
    { keys: ['любов', 'любим', 'сердц', 'целу', 'love', 'heart', 'kiss', 'you', 'baby', 'darling'], emojis: ['❤️‍🔥', '💝', '💖', '🥰'] },
    { keys: ['рок', 'rock', 'dance', 'танц', 'диско', 'disco', 'party', 'клуб', 'бит', 'pop', 'mix', 'remix', 'cover'], emojis: ['🎸', '🪩', '🎧', '🎤'] },
    { keys: ['дет', 'малыш', 'хор', 'улыбк', 'весел', 'весё', 'игруш', 'мишк', 'зайк', 'kids', 'baby', 'smile', 'toy', 'happy'], emojis: ['🧸', '🎶', '🎵', '🎈'] },
    { keys: ['дом', 'семь', 'окн', 'home', 'family', 'house', 'town', 'город'], emojis: ['🏠', '🏡', '🕯️'] },
    { keys: ['песн', 'музык', 'мелод', 'вальс', 'джаз', 'song', 'music', 'waltz', 'jazz', 'carol'], emojis: ['🎵', '🎶', '🎷', '🎹'] }
  ];

  const FALLBACK_POOL = [
    '🎄', '❄️', '🎁', '🌟', '✨', '☃️', '🎅', '🔔',
    '🎉', '🌨️', '🎊', '🦌', '🧣', '⛸️', '🎇', '🎆',
    '🛷', '🕯️', '🥂', '🧸', '🪩', '🎵', '🎶', '⭐',
    '🌠', '🧤', '☕', '🪄', '🎀', '💝', '🌲', '🍾'
  ];

  function pickSmartEmoji(title, artist, usedEmojis, excludeEmoji) {
    const text = `${title || ''} ${artist || ''}`.toLowerCase();
    const usedSet = new Set(Array.isArray(usedEmojis) ? usedEmojis.filter(Boolean) : []);
    const matched = [];

    for (const rule of RULES) {
      for (const k of rule.keys) {
        if (text.includes(k)) {
          for (const em of rule.emojis) {
            if (!matched.includes(em)) matched.push(em);
          }
          break;
        }
      }
    }

    const filterCandidates = (pool) => {
      const noExclude = excludeEmoji ? pool.filter(e => e !== excludeEmoji) : pool;
      const base = noExclude.length ? noExclude : pool;
      const unused = base.filter(e => !usedSet.has(e));
      return unused.length ? unused : base;
    };

    const candidates = matched.length ? filterCandidates(matched) : filterCandidates(FALLBACK_POOL);
    return candidates[Math.floor(Math.random() * candidates.length)] || '🎄';
  }

  root.SmartEmoji = {
    pick: pickSmartEmoji,
    pool: FALLBACK_POOL,
    rules: RULES
  };
})(window);
