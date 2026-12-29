package ru.pim.chat

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.provider.Settings

// Служебный канал всегда тихий. Звук сообщений пользователь меняет в Android.
// Текст переписки, адрес сервера и отправитель не попадают на экран блокировки.
class ChatAlerts(private val context: Context) {
    companion object {
        const val MESSAGES = "pim.messages"
        const val SERVICE_ID = 101
        private const val STATUS = "pim.connection"
        private const val INBOX_ID = 102
    }
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val open = PendingIntent.getActivity(context, 0,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    init {
        manager.createNotificationChannel(NotificationChannel(STATUS,"Соединение с сервером",
            NotificationManager.IMPORTANCE_LOW).apply {
            setSound(null,null)
            setShowBadge(false)
        })
        manager.createNotificationChannel(NotificationChannel(MESSAGES,"Новые сообщения",
            NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(Settings.System.DEFAULT_NOTIFICATION_URI,AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            lockscreenVisibility = Notification.VISIBILITY_PRIVATE
        })
    }

    fun allowed() = manager.areNotificationsEnabled() &&
        manager.getNotificationChannel(MESSAGES).importance != NotificationManager.IMPORTANCE_NONE

    fun audible() = allowed() && manager.getNotificationChannel(MESSAGES).let {
        it.importance >= NotificationManager.IMPORTANCE_DEFAULT && it.sound != null
    }

    private fun base(channel: String) = Notification.Builder(context,channel)
        .setContentTitle("PIM Chat").setSmallIcon(R.drawable.chat_notice)
        .setContentIntent(open).setVisibility(Notification.VISIBILITY_PRIVATE)

    fun status(text: String): Notification = base(STATUS).setContentText(text)
        .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
        .setCategory(Notification.CATEGORY_SERVICE).build()

    fun update(text: String) = manager.notify(SERVICE_ID,status(text))

    fun alert(test: Boolean = false) {
        if (!allowed()) return
        val notice = base(MESSAGES).setAutoCancel(true).setCategory(Notification.CATEGORY_MESSAGE)
            .setContentText(if (test) "Проверка звука PIM Chat" else "Есть новые сообщения")
        if (test) notice.setTimeoutAfter(8000)
        manager.notify(if (test) 103 else INBOX_ID,notice.build())
    }
    fun clear() = manager.cancel(INBOX_ID)
}
