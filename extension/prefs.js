import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class TopbarMailPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const notifications = new Adw.PreferencesGroup({title: '新着メールの通知'});
        page.add(notifications);
        const mode = new Adw.ComboRow({
            title: '通知の表示先',
            model: Gtk.StringList.new(['上部バーのみ', '通知一覧にも表示', '通知一覧とポップアップにも表示']),
        });
        notifications.add(mode);
        settings.bind('notification-mode', mode, 'selected', Gio.SettingsBindFlags.DEFAULT);

        const detail = new Adw.ComboRow({
            title: '通知に表示する内容',
            model: Gtk.StringList.new(['新着のお知らせのみ', '差出人', '差出人・宛先・件名']),
        });
        notifications.add(detail);
        settings.bind('notification-detail', detail, 'selected', Gio.SettingsBindFlags.DEFAULT);
        const update = () => {
            mode.subtitle = ['通知一覧にもポップアップにも出しません', 'ポップアップは出しません',
                'GNOME の通知設定に従います'][mode.selected];
            detail.sensitive = mode.selected !== 0;
        };
        mode.connect('notify::selected', update);
        update();

        const panel = new Adw.PreferencesGroup({title: '上部バーと自動確認'});
        page.add(panel);
        const count = new Adw.SwitchRow({title: '上部バーに未読数を表示'});
        panel.add(count);
        settings.bind('show-count', count, 'active', Gio.SettingsBindFlags.DEFAULT);
        const interval = Adw.SpinRow.new_with_range(1, 60, 1);
        interval.title = '自動確認の間隔（分）';
        interval.subtitle = 'メニューを開いたときにも確認します';
        panel.add(interval);
        settings.bind('interval-minutes', interval, 'value', Gio.SettingsBindFlags.DEFAULT);
    }
}
