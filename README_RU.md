# ComfyUI-MultiForge

[English](README.md) | **Русский**

Набор кастомных нод для ComfyUI под разные задачи работы со звуком: визуальная обрезка и добавление тишины, предпросмотр с отображением волны, выбор регионов для инпейнтинга/сшивки треков в Stable Audio 3 и восстановление качества аудио через [Apollo](https://github.com/JusperLee/Apollo).


## Что внутри (категория `MultiForge/Audio`)

### Загрузка, прослушка и сохранение
* **Load Audio Waveform** — загрузка аудио/видео из папки `input` (или другой выбранной папки с диска), отображение волны и встроенный плеер. Поддерживает drag-and-drop файлов из проводника. *(Для видео есть ограничение по размеру — не больше ~500 МБ, иначе браузеру может не хватить памяти для декодирования волны).*
![Load Audio Waveform](assets/load_audio.png)

* **Preview Audio Waveform** — предпросмотр аудио с волной без сохранения в `output` (пишет во временную папку `temp`). Есть сквозной выход `AUDIO`, можно ставить в разрыв цепи.
![Preview Audio Waveform](assets/preview_audio.png)

* **Save Audio Waveform** — сохранение аудио в `flac`, `mp3` или `opus` с отображением волны и плеером.
![Save Audio Waveform](assets/save_audio.png)

### Редактирование и сшивка
* **Audio Trim & Pad** — визуальная подрезка аудио и добавление тишины в начале и в конце. Есть шкала тактов (bars), привязка к `1/4 Bar`, автоопределение BPM и вывод исходной/итоговой длительности.
![Audio Trim & Pad](assets/trim_pad.png)

* **SA3 Inpaint / Stitch Region** — визуальный таймлайн для **Stable Audio 3**, позволяющий выбрать 1 или 2 региона перегенерации, подогнать и сшить два трека (`A` и `B`) по тактам с предпрослушкой. Для самого инпейнтинга работает в связке с нодами из репозитория [Stable Audio 3 Editing](https://github.com/pavel-zinchenko/comfyui-stable-audio-3-edit).
![SA3 Inpaint / Stitch Region](assets/inpaint_stitch.png)

* **SA3 Inpaint Composite (Lossless)** — склейка перегенерированных участков с исходным треком для предотвращения потери качества звука при перегенерациях.
* **SA3 Inpaint Region** — исправленный аналог стандартной ноды выбора региона из пакета [Stable Audio 3 Editing](https://github.com/pavel-zinchenko/comfyui-stable-audio-3-edit).

### Восстановление качества
* **Apollo Audio Restore (44.1kHz)** — обёртка для модели [Apollo](https://github.com/JusperLee/Apollo) для восстановления сжатого/испорченного аудио с обработкой по чанкам (для моделей `Standard`, `Medium/Large`, `XL`).


## Управление в таймлайне / плеере
* **ЛКМ / перетаскивание** — установка курсора воспроизведения, перетаскивание хендлов обрезки или границ первого региона инпейнтинга (на нижней шкале).
* **Shift + ЛКМ / перетаскивание** — установка и редактирование второго региона инпейнтинга (на нижней шкале).
* **Alt + ЛКМ / перетаскивание** — сдвиг второй волны (`B`) по таймлайну (или перетаскивание за зелёную ручку плашки `B`).
* **Колёсико мыши** — зум волны относительно курсора.
* **Средняя кнопка мыши + перетаскивание** — перемещение по зазумленной волне.
* **Пробел (`Space`)** — Play / Stop для выделенной или последней активной ноды.


## Установка

1. Клонируйте репозиторий в папку `ComfyUI/custom_nodes/`:
   ```bash
   cd ComfyUI/custom_nodes
   git clone https://github.com/alexey-solovyov/ComfyUI-MultiForge.git
   ```
2. Установите зависимости из `requirements.txt` в Python, который использует ваш ComfyUI:
   ```bash
   # Пример для Windows Portable:
   ..\..\..\python_embeded\python.exe -m pip install -r ComfyUI-MultiForge/requirements.txt

   # Для обычного venv / conda:
   pip install -r ComfyUI-MultiForge/requirements.txt
   ```
3. *(Для инпейнтинга в Stable Audio 3)* Установите всё необходимое для работы стандартного воркфлоу Stable Audio 3 из библиотеки ComfyUI (Templates) и установите дополнение [Stable Audio 3 Editing](https://github.com/pavel-zinchenko/comfyui-stable-audio-3-edit) через ComfyUI Manager либо вручную из репозитория.
4. Перезапустите ComfyUI и обновите страницу в браузере (`Ctrl + F5`).


## Модели для Apollo (опционально)
Если планируете пользоваться нодой **Apollo Audio Restore (44.1kHz)**:
1. Создайте папку `ComfyUI/models/apollo/`.
2. Скачайте официальный чекпоинт из репозитория [JusperLee/Apollo на Hugging Face](https://huggingface.co/JusperLee/Apollo) (или совместимые кастомные чекпоинты) и положите файл (`.bin` / `.pth` / `.ckpt`) в `ComfyUI/models/apollo/`.
3. Выберите файл модели и подходящую архитектуру в настройках ноды: `Standard` — для официального чекпоинта, `Medium/Large` или `XL` — для кастомных.


## Пример воркфлоу

Готовый пример воркфлоу, показывающий работу **SA3 Inpaint / Stitch Region** и **SA3 Inpaint Composite (Lossless)** внутри сабграфа Stable Audio 3, находится в файле [`workflows/SA3_Inpaint_Stitch_Example.json`](workflows/SA3_Inpaint_Stitch_Example.json).

* Просто перетащите `.json`-файл на холст ComfyUI, чтобы открыть его.
* Внутри воркфлоу есть заметки со ссылками на скачивание моделей и путями их размещения.


## Авторство и лицензии
* Код нод и интерфейса **ComfyUI-MultiForge** распространяется по лицензии **MIT License**.
* Пакет `look2hear` взят из проекта [JusperLee/Apollo](https://github.com/JusperLee/Apollo) (Kai Li, Yi Luo — Tsinghua University / Tencent AI Lab) и распространяется по лицензии **CC BY-SA 4.0** (см. `look2hear/LICENSE`).


### Citation (Apollo)
---
```bibtex
@inproceedings{li2025apollo,
  title={Apollo: Band-sequence Modeling for High-Quality Music Restoration in Compressed Audio},
  author={Li, Kai and Luo, Yi},
  booktitle={IEEE International Conference on Acoustics, Speech and Signal Processing (ICASSP)},
  year={2025},
  organization={IEEE}
}
```