# Student data API request

**System:** Appuri Hogosha, the parent and student app for Japan Digital University  
**Student key:** Talaba ID. Example: 2300129 (Soliyev Ulanbek).


## APIs

1. GET /students/{student_id}/visits?date=2026-11-26
2. GET /students/{student_id}/grades
3. GET /students/{student_id}/attendance
4. GET /students/{student_id}/credits


## Sample JSON

University visit. Empty when nothing was recorded today:

```json
{
  "student_id": "2300129",
  "date": "2026-11-26",
  "visits": []
}
```

University visit when a passage exists. One object per passage:

```json
{
  "student_id": "2300129",
  "date": "2026-11-26",
  "visits": [
    { "time": "08:14" }
  ]
}
```

Grades. Score is the assignment point shown on the screen (for example 5).

```json
{
  "student_id": "2300129",
  "overall_percent": 100,
  "subjects": [
    {
      "subject_name": "Django",
      "percent": 100,
      "assignments": [
        { "title": "1-topshiriq", "due_date": "2026-10-15", "score": 5 },
        { "title": "2-topshiriq", "due_date": "2026-10-20", "score": 5 }
      ]
    },
    {
      "subject_name": "Project management",
      "percent": 0,
      "assignments": []
    }
  ]
}
```

Attendance. present is Keldi. absent is Kelmadi.

```json
{
  "student_id": "2300129",
  "overall_percent": 84,
  "subjects": [
    {
      "subject_name": "Project management",
      "percent": 86,
      "lessons": [
        {
          "date": "2026-10-06",
          "lesson": "3-para (zali-xona)",
          "status": "present"
        },
        {
          "date": "2026-11-03",
          "lesson": "3-para (zali-xona)",
          "status": "absent"
        }
      ]
    },
    {
      "subject_name": "Django",
      "percent": 83,
      "lessons": []
    }
  ]
}
```

Credits. grade is the letter (A, B). passed is the check mark.

```json
{
  "student_id": "2300129",
  "overall_percent": 100,
  "groups": [
    {
      "name": "IT",
      "percent": 100,
      "subjects": [
        { "subject_name": "Visual Programming", "grade": "B", "passed": true },
        { "subject_name": "HTML, CSS and JavaScript", "grade": "A", "passed": true }
      ]
    },
    { "name": "Japanese", "percent": 100, "subjects": [] },
    { "name": "Cowork", "percent": 100, "subjects": [] },
    { "name": "employability", "percent": 100, "subjects": [] },
    { "name": "wlu", "percent": 100, "subjects": [] }
  ]
}
```


