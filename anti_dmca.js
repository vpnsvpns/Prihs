/**
 * Standalone Anti-DMCA & Anti-Censorship Plugin for Lampa
 * 
 * Совместим с любой версией Лампы (LG webOS, Samsung Tizen, Android TV, ПК, Браузер)
 * Снимает блокировки правообладателей (DMCA), региональные ограничения (ЛГБТ)
 * и возвращает онлайн-просмотр без вмешательства в работу TMDB прокси.
 */
(function () {
    'use strict';

    if (window.__lampa_anti_dmca_installed) return;
    window.__lampa_anti_dmca_installed = true;

    // 1. Защита от бага Лампы `countries.join is not a function`
    if (typeof String.prototype.join !== 'function') {
        String.prototype.join = function () {
            return this.toString();
        };
    }

    // 2. Безопасная заглушка для Android на платформах без Android (webOS, Tizen, ПК)
    if (typeof window.Android === 'undefined') {
        window.Android = {
            openBrowser: function (url) {
                try {
                    window.open(url, '_blank');
                } catch (e) {}
            }
        };
    }

    // 3. Блокировка клиентских списков цензуры (DMCA и ЛГБТ)
    function lockSettings() {
        try {
            if (!window.lampa_settings) window.lampa_settings = {};
            if (!window.lampa_settings.disable_features) window.lampa_settings.disable_features = {};

            window.lampa_settings.disable_features.dmca = true;
            window.lampa_settings.disable_features.lgbt = true;
            window.lampa_settings.disable_features.kinopoisk = true;

            try {
                Object.defineProperty(window.lampa_settings, 'dcma', {
                    get: function () { return false; },
                    set: function () {},
                    configurable: true,
                    enumerable: true
                });
            } catch (e) {
                window.lampa_settings.dcma = false;
            }

            try {
                Object.defineProperty(window.lampa_settings, 'lgbt', {
                    get: function () { return false; },
                    set: function () {},
                    configurable: true,
                    enumerable: true
                });
            } catch (e) {
                window.lampa_settings.lgbt = false;
            }
        } catch (e) {}
    }

    lockSettings();

    // 4. Очистка карточки от блокировок
    function unblock(card) {
        if (!card || typeof card !== 'object') return;
        card.blocked = false;
        card.lgbt = false;

        if (card.movie && typeof card.movie === 'object') {
            card.movie.blocked = false;
            card.movie.lgbt = false;
        }
    }

    function init() {
        var L = window.Lampa;
        if (!L) return;

        lockSettings();

        // 1. Отключаем проверку DMCA в Utils (чтобы TMDB не отменял загрузку карточки с ошибкой)
        if (L.Utils) {
            L.Utils.dcma = function () {
                return false;
            };
        }

        // 2. Страховка TMDB.parseCountries: всегда возвращать массив
        if (L.TMDB && typeof L.TMDB.parseCountries === 'function' && !L.TMDB.parseCountries.__anti_dmca) {
            var origParseCountries = L.TMDB.parseCountries;
            L.TMDB.parseCountries = function (movie) {
                try {
                    var res = origParseCountries.apply(this, arguments);
                    return Array.isArray(res) ? res : [];
                } catch (e) {
                    return [];
                }
            };
            L.TMDB.parseCountries.__anti_dmca = true;
        }

        // 3. Отключаем перехват карточек сервисом Кинопоиска
        // (устраняет скрытие кнопок балансеров и вызов несуществующего Android.openBrowser)
        if (L.ServiceKinopoisk) {
            L.ServiceKinopoisk.find = function () {
                return null;
            };
            L.ServiceKinopoisk.available = function () {
                return false;
            };
            if (L.ServiceKinopoisk.allow) {
                L.ServiceKinopoisk.allow = function () {
                    return [];
                };
            }
        }

        // 4. Отключаем ключевые слова для ЛГБТ блокировки
        if (window.Keys && window.Keys.lgbt) {
            window.Keys.lgbt = [];
        }

        // 5. Отключаем блокировку в хранилище Storage
        if (L.Storage) {
            try {
                L.Storage.set('lgbt_content_block', false);
                var origField = L.Storage.field;
                if (origField && !origField.__anti_dmca) {
                    L.Storage.field = function (name) {
                        if (name === 'lgbt_content_block') return false;
                        return origField.apply(this, arguments);
                    };
                    L.Storage.field.__anti_dmca = true;
                }
            } catch (e) {}
        }

        // 6. Снимаем флаги блокировки во всех событиях карточки
        if (L.Listener && !L.Listener.__anti_dmca_installed) {
            L.Listener.follow('full', function (e) {
                if (!e) return;
                if (e.data) unblock(e.data);
                if (e.object) {
                    if (e.object.card) unblock(e.object.card);
                    if (e.object.movie) unblock(e.object.movie);
                }
            });

            L.Listener.follow('activity', function (e) {
                if (e && e.object && e.object.card) {
                    unblock(e.object.card);
                }
            });

            L.Listener.__anti_dmca_installed = true;
        }
    }

    init();
    setInterval(init, 2000);

    if (window.appready) {
        init();
    } else if (window.Lampa && Lampa.Listener) {
        Lampa.Listener.follow('app', function (e) {
            if (e.type === 'ready') init();
        });
    } else {
        document.addEventListener('DOMContentLoaded', init);
    }

    console.log('[Anti-DMCA]', 'Плагин обхода блокировок успешно запущен.');
})();
